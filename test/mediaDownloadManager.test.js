import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store/store.js';
import {
  MediaDownloadManager,
  extractSeriesFolderName,
  sanitizeFolderSlug,
} from '../src/control/mediaDownloadManager.js';

describe('MediaDownloadManager naming & queue state machine', () => {
  it('extracts clean series folder names and strips release tags', () => {
    assert.equal(
      extractSeriesFolderName(
        '',
        'Stranger-Things-S01E01-The-Vanishing-of-Will-Byers-1080p-10Bit-BluRay.mkv'
      ),
      'Stranger Things'
    );
    assert.equal(
      sanitizeFolderSlug('My:Show/2024*<Test>?|Name'),
      'My Show 2024 Test Name'
    );
  });

  it('marks job failed immediately with clear message when MTProto credentials are missing', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-dl-test-'));
    try {
      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      const sentCards = [];
      const fakeApi = {
        sendMessage: async (chatId, text, extra) => {
          sentCards.push({ chatId, text, extra });
          return { message_id: 101 };
        },
        editMessageText: async (chatId, messageId, text, extra) => {
          sentCards.push({ chatId, messageId, text, extra });
        },
      };

      const mgr = new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        mediaInboxDir: path.join(tmpDir, 'inbox'),
      });

      const handled = await mgr.handleIncomingMedia({
        api: fakeApi,
        from: { id: 42 },
        chat: { id: 42 },
        message: {
          message_id: 7,
          video: {
            file_id: 'f1',
            file_unique_id: 'u1',
            file_size: 500 * 1024 * 1024,
            file_name: 'Stranger-Things-S01E01-1080p.mkv',
          },
        },
      });

      assert.equal(handled, true);
      assert.equal(sentCards.length, 1);
      assert.match(
        sentCards[0].text,
        /Large files need TELEGRAM_API_ID and TELEGRAM_API_HASH in \.env \(free from my\.telegram\.org\)/
      );
      const queue = store.get('mediaQueue', []);
      assert.equal(queue[0].items[0].status, 'failed');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('recovers interrupted downloading jobs back to queued while preserving .part files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-dl-rec-'));
    try {
      const folderPath = path.join(tmpDir, 'inbox', 'Dark');
      fs.mkdirSync(folderPath, { recursive: true });
      const partPath = path.join(folderPath, 'Dark.S01E01.mkv.part');
      fs.writeFileSync(partPath, Buffer.alloc(512 * 1024));

      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      store.set('mediaQueue', [
        {
          batchId: 'b1',
          seriesName: 'Dark',
          folderPath,
          chatId: 42,
          status: 'downloading',
          items: [
            {
              fileUniqueId: 'u1',
              messageId: 10,
              fileName: 'Dark.S01E01.mkv',
              fileSize: 2 * 1024 * 1024,
              bytesDownloaded: 0,
              status: 'downloading',
            },
          ],
        },
      ]);

      new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        mediaInboxDir: path.join(tmpDir, 'inbox'),
      });

      const recovered = store.get('mediaQueue', []);
      assert.equal(recovered[0].status, 'queued');
      assert.equal(recovered[0].items[0].status, 'queued');
      assert.equal(recovered[0].items[0].bytesDownloaded, 512 * 1024);
      assert.equal(fs.existsSync(partPath), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles pause, resume, retry, and cancel callbacks and deletes .part on cancel', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-dl-cb-'));
    try {
      const folderPath = path.join(tmpDir, 'inbox', 'Dark');
      fs.mkdirSync(folderPath, { recursive: true });
      const partPath = path.join(folderPath, 'Dark.S01E01.mkv.part');
      fs.writeFileSync(partPath, Buffer.alloc(1024));

      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      store.set('mediaQueue', [
        {
          batchId: 'b2',
          seriesName: 'Dark',
          folderPath,
          chatId: 42,
          statusMessageId: 55,
          status: 'downloading',
          items: [
            {
              fileUniqueId: 'u1',
              messageId: 10,
              fileName: 'Dark.S01E01.mkv',
              fileSize: 2048,
              bytesDownloaded: 1024,
              status: 'failed',
              attempts: 5,
              error: 'Network timeout',
            },
          ],
        },
      ]);

      const fakeApi = {
        sendMessage: async () => ({ message_id: 55 }),
        editMessageText: async () => {},
      };
      const fakeCtx = {
        api: fakeApi,
        answerCallbackQuery: async () => {},
      };

      const mgr = new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        mediaInboxDir: path.join(tmpDir, 'inbox'),
      });

      await mgr.handleQueueCallback(fakeCtx, 'hf:dl_pause:b2');
      assert.equal(store.get('mediaQueue')[0].status, 'paused');

      await mgr.handleQueueCallback(fakeCtx, 'hf:dl_resume:b2');
      assert.equal(store.get('mediaQueue')[0].status, 'queued');

      await mgr.handleQueueCallback(fakeCtx, 'hf:dl_retry:b2');
      assert.equal(store.get('mediaQueue')[0].items[0].status, 'queued');
      assert.equal(store.get('mediaQueue')[0].items[0].attempts, 0);

      await mgr.handleQueueCallback(fakeCtx, 'hf:dl_cancel:b2');
      assert.equal(store.get('mediaQueue')[0].status, 'cancelled');
      assert.equal(fs.existsSync(partPath), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('organizes series into <Series>/Season <N> and movies into Movies/<Title (Year)>', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-dl-org-'));
    try {
      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      const mgr = new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        mediaInboxDir: path.join(tmpDir, 'inbox'),
      });

      const s1 = mgr.resolveMediaDestination('', 'Stranger_Things_S01E01_The_Vanishing_of_Will_Byers.mkv', 42);
      assert.equal(s1.kind, 'series');
      assert.equal(s1.seriesName, 'Stranger Things');
      assert.equal(path.basename(s1.folderPath), 'Season 1');
      assert.equal(path.basename(s1.streamRootPath), 'Stranger Things');

      // Reuse same folder ignoring case/punctuation
      const s2 = mgr.resolveMediaDestination('', 'stranger.things.S01E02.1080p.mkv', 42);
      assert.equal(s2.folderPath, s1.folderPath);

      const mov = mgr.resolveMediaDestination('', 'Inception.2010.1080p.BluRay.x264.mkv', 42);
      assert.equal(mov.kind, 'movie');
      assert.equal(mov.seriesName, 'Inception (2010)');
      assert.equal(path.basename(path.dirname(mov.folderPath)), 'Movies');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('replies to unsupported files and safely deletes library items with audit & cleanup', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-dl-del-'));
    try {
      const inbox = path.join(tmpDir, 'inbox');
      const seasonDir = path.join(inbox, 'Dark', 'Season 1');
      fs.mkdirSync(seasonDir, { recursive: true });
      const epPath = path.join(seasonDir, 'Dark.S01E01.mkv');
      fs.writeFileSync(epPath, Buffer.alloc(2048));

      const audits = [];
      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      store.set('mediaHistory', [
        { fileHash: 'h1', rootPath: path.join(inbox, 'Dark'), relPath: 'Season 1/Dark.S01E01.mkv', position: 50 },
      ]);

      const mgr = new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        taskManager: { recordAudit: (a, act, d) => audits.push({ a, act, d }) },
        mediaInboxDir: inbox,
      });

      const replies = [];
      await mgr.handleIncomingMedia({
        api: {},
        from: { id: 42 },
        chat: { id: 42 },
        message: { message_id: 9, document: { file_id: 'd1', file_name: 'notes.pdf', mime_type: 'application/pdf' } },
        reply: async (t) => replies.push(t),
      });
      assert.match(replies[0], /Unsupported file type/);

      // Reject root or traversal
      assert.equal(mgr.inspectDeleteTarget('').ok, false);
      assert.equal(mgr.inspectDeleteTarget('../outside').ok, false);

      const inspected = mgr.inspectDeleteTarget('Dark/Season 1/Dark.S01E01.mkv');
      assert.equal(inspected.ok, true);
      assert.equal(inspected.fileCount, 1);

      const delRes = await mgr.deleteLibraryTarget('Dark/Season 1/Dark.S01E01.mkv', { actor: 'admin1' });
      assert.equal(delRes.ok, true);
      assert.equal(fs.existsSync(epPath), false);
      // Empty Season 1 and Dark folders are cleaned up, inbox remains
      assert.equal(fs.existsSync(path.join(inbox, 'Dark')), false);
      assert.equal(fs.existsSync(inbox), true);
      assert.equal(store.get('mediaHistory', []).length, 0);
      assert.equal(audits[0].act, 'media:delete');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates MTProto credentials with quotes stripped and renders diagnostics panel', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-dl-diag-'));
    try {
      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      const mgr = new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        telegramApiId: ' "123456" ',
        telegramApiHash: " 'abcdef123456' ",
        mediaInboxDir: path.join(tmpDir, 'inbox'),
      });
      assert.equal(mgr.hasMtprotoCredentials(), true);
      assert.equal(mgr.telegramApiId, 123456);
      assert.equal(mgr.telegramApiHash, 'abcdef123456');

      const badMgr = new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        telegramApiId: 'not-a-number',
        telegramApiHash: '',
        mediaInboxDir: path.join(tmpDir, 'inbox'),
      });
      assert.equal(badMgr.hasMtprotoCredentials(), false);
      assert.equal(badMgr.getMtprotoStatusText(), 'not configured');

      const { renderDownloadsDiagnosticsPanel } = await import('../src/ui/panels.js');
      const panel = renderDownloadsDiagnosticsPanel({
        credsOk: true,
        sessionPresent: false,
        apiReach: { ok: true, ms: 42 },
        dc443: { ok: false, error: 'ETIMEDOUT' },
        dc80: { ok: false, error: 'ETIMEDOUT' },
        connected: false,
        mode: 'TCP',
        lastError: "Network is blocking Telegram's servers",
        lastConnectedIst: 'Never',
        summary: 'Telegram data-center ports 443 and 80 are blocked by firewall or ISP.',
      });
      assert.match(panel.text, /MTPROTO CONNECTION DIAGNOSTICS/);
      assert.match(panel.text, /✅ Credentials/);
      assert.match(panel.text, /❌ DC 149\.154\.167\.51:443/);
      assert.match(panel.text, /Summary:/);
      assert.equal(mgr.currentWorkers, 8);
      assert.equal(mgr.maxConcurrentDownloads, 2);
      assert.equal(mgr.mtprotoMode, 'TCP');

      const { renderDownloadsPanel } = await import('../src/ui/panels.js');
      const dlPanel = renderDownloadsPanel({
        overview: {
          mtprotoStatus: 'connected (TCP)',
          activeCount: 1,
          queuedCount: 0,
          failedCount: 0,
          freeBytes: 50 * 1024 * 1024 * 1024,
          activeItems: [
            {
              batchId: 'b1',
              itemId: 'i1',
              fileName: 'Episode1.mkv',
              fileSize: 500 * 1024 * 1024,
              bytesDownloaded: 100 * 1024 * 1024,
              bytesPerSec: 38.2 * 1024 * 1024,
              avgBytesPerSec: 34.1 * 1024 * 1024,
              workers: 12,
              mode: 'TCP',
              status: 'downloading',
            },
          ],
          failedItems: [],
        },
        library: { entries: [], page: 0, totalPages: 1 },
        assignRef: () => 0,
      });
      assert.match(dlPanel.text, /38\.2 MB\/s/);
      assert.doesNotMatch(dlPanel.text, /12 workers/);
      assert.doesNotMatch(dlPanel.text, /TCP/);

      mgr.disconnect();
      badMgr.disconnect();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates host folders, switches MediaServer folder in-place, and renders hosting panel', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-host-'));
    try {
      const inbox = path.join(tmpDir, 'inbox');
      const f1 = path.join(inbox, 'SeriesA', 'Season 1');
      const f2 = path.join(inbox, 'SeriesB');
      fs.mkdirSync(f1, { recursive: true });
      fs.mkdirSync(f2, { recursive: true });
      fs.writeFileSync(path.join(f1, 'ep1.mkv'), Buffer.alloc(1024));
      fs.writeFileSync(path.join(f2, 'movie.mp4'), Buffer.alloc(2048));

      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      const mgr = new MediaDownloadManager({
        botToken: '123:test',
        adminIds: [42],
        mediaServer: null,
        store,
        mediaInboxDir: inbox,
      });

      assert.equal(mgr.resolveHostFolder('').ok, false);
      assert.equal(mgr.resolveHostFolder('../outside').ok, false);
      assert.equal(mgr.resolveHostFolder('SeriesB/movie.mp4').ok, false);
      const valid = mgr.resolveHostFolder('SeriesA/Season 1');
      assert.equal(valid.ok, true);
      assert.equal(valid.fileCount, 1);

      const { MediaServer } = await import('../src/control/mediaServer.js');
      const srv = new MediaServer({ store, ttlMin: 60 });
      try {
        const st1 = await srv.start({ folder: f1, actor: 'admin' });
        assert.equal(st1.running, true);
        const port1 = new URL(st1.localUrl).port;
        const tok1 = new URL(st1.localUrl).pathname;

        // Same folder returns existing token
        const stSame = await srv.start({ folder: f1, actor: 'admin' });
        assert.equal(new URL(stSame.localUrl).pathname, tok1);

        // Different folder switches in-place on same port with new token
        const st2 = await srv.start({ folder: f2, actor: 'admin' });
        assert.equal(new URL(st2.localUrl).port, port1);
        assert.notEqual(new URL(st2.localUrl).pathname, tok1);
        assert.equal(st2.folderName, 'SeriesB');
      } finally {
        await srv.stop({ actor: 'test' });
      }

      const { renderDownloadsPanel, renderLibraryHostingPanel } = await import('../src/ui/panels.js');
      const libPanel = renderDownloadsPanel({
        overview: { mtprotoStatus: 'connected', activeCount: 0, queuedCount: 0, failedCount: 0, activeItems: [], failedItems: [] },
        library: {
          relDir: 'SeriesA',
          page: 0,
          totalPages: 1,
          entries: [
            { name: 'Season 1', relPath: 'SeriesA/Season 1', isDir: true, size: 1024, fileCount: 1 },
            { name: 'ep1.mkv', relPath: 'SeriesA/ep1.mkv', isDir: false, size: 1024, fileCount: 1 },
          ],
        },
        relDir: 'SeriesA',
        assignRef: (r) => r,
      });
      const btns = libPanel.reply_markup.inline_keyboard.flat().map((b) => b.text);
      assert.ok(btns.some((t) => t.includes('🎬 Host')));
      assert.ok(btns.includes('🎬 Host this folder'));
      assert.equal(btns.some((t) => t.startsWith('🗑 Delete ep1')), false);

      const hostPanel = renderLibraryHostingPanel({
        status: { running: true, localUrl: 'http://127.0.0.1:1234/tok/', publicUrl: null },
        folderName: 'Season 1',
        fileCount: 1,
        totalBytes: 1024,
      });
      assert.match(hostPanel.text, /Season 1/);
      assert.match(hostPanel.text, /Live until/);
      assert.match(hostPanel.text, /Creating public link/);
      assert.ok(hostPanel.reply_markup.inline_keyboard.flat().some((b) => b.text === '🏠 Open Local'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports concurrent multi-session MediaServer hosting, per-token isolation, and Running Servers UI', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-multi-'));
    try {
      const f1 = path.join(tmpDir, 'ShowOne');
      const f2 = path.join(tmpDir, 'MovieTwo');
      fs.mkdirSync(f1, { recursive: true });
      fs.mkdirSync(f2, { recursive: true });
      fs.writeFileSync(path.join(f1, 'one.txt'), 'alpha');
      fs.writeFileSync(path.join(f2, 'two.txt'), 'bravo');

      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      const { MediaServer } = await import('../src/control/mediaServer.js');
      const srv = new MediaServer({ store, ttlMin: 60 });
      try {
        const s1 = await srv.start({ folder: f1, actor: 'admin' });
        const s2 = await srv.start({ folder: f2, actor: 'admin' });
        assert.equal(srv.getSessionCount(), 2);
        assert.equal(new URL(s1.localUrl).port, new URL(s2.localUrl).port);
        assert.notEqual(s1.sessionId, s2.sessionId);

        // Reuse existing session when hosting same folder again
        const s1Again = await srv.start({ folder: f1, actor: 'admin' });
        assert.equal(s1Again.sessionId, s1.sessionId);
        assert.equal(srv.getSessionCount(), 2);

        // Per-token isolation: token1 sees one.txt (200) and not two.txt (404)
        const port = new URL(s1.localUrl).port;
        const tok1 = new URL(s1.localUrl).pathname.replace(/\//g, '');
        const tok2 = new URL(s2.localUrl).pathname.replace(/\//g, '');
        const r1Ok = await fetch(`http://127.0.0.1:${port}/${tok1}/one.txt`);
        assert.equal(r1Ok.status, 200);
        const r1Iso = await fetch(`http://127.0.0.1:${port}/${tok1}/two.txt`);
        assert.equal(r1Iso.status, 404);
        const r2Ok = await fetch(`http://127.0.0.1:${port}/${tok2}/two.txt`);
        assert.equal(r2Ok.status, 200);

        // Stopping session 1 leaves session 2 running
        await srv.stopSession(s1.sessionId, { actor: 'admin' });
        assert.equal(srv.getSessionCount(), 1);
        assert.equal(srv.isRunning(), true);
        const r1Gone = await fetch(`http://127.0.0.1:${port}/${tok1}/one.txt`);
        assert.equal(r1Gone.status, 404);
        const r2Still = await fetch(`http://127.0.0.1:${port}/${tok2}/two.txt`);
        assert.equal(r2Still.status, 200);

        const { renderRunningServersPanel, renderRunningServerLinksPanel } = await import('../src/ui/panels.js');
        const listPanel = renderRunningServersPanel(srv.listSessions(), { page: 0 });
        assert.match(listPanel.text, /Media Servers · 1 live/);
        assert.match(listPanel.text, /MovieTwo/);
        const confirmPanel = renderRunningServersPanel(srv.listSessions(), { confirmStopAll: true });
        assert.match(confirmPanel.text, /Stop all 1 running servers\?/);
        const linksPanel = renderRunningServerLinksPanel(srv.getStatus(s2.sessionId));
        assert.ok(linksPanel.reply_markup.inline_keyboard.flat().some((b) => b.text === '🏠 Open Local'));
      } finally {
        await srv.stopAll({ actor: 'test' });
        assert.equal(srv.isRunning(), false);
        assert.equal(srv.getSessionCount(), 0);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
