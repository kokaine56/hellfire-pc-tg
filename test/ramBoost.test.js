import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store/store.js';
import {
  addToKeepList,
  closeSelectedProcesses,
  getCleanSuggestions,
  getKeepList,
  getRamBoostOverview,
  removeFromKeepList,
} from '../src/control/ramBoost.js';
import {
  renderCleanBgPanel,
  renderDashboardPanel,
  renderRamBoostPanel,
  renderRamBoostResultPanel,
  renderTopAppCloseConfirmPanel,
} from '../src/ui/panels.js';

describe('RAM Boost feature', () => {
  it('persists and manages the Keep list in Store', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-ram-'));
    try {
      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      assert.deepEqual(getKeepList(store), []);

      addToKeepList(store, 'Discord.exe');
      addToKeepList(store, 'discord');
      assert.deepEqual(getKeepList(store), ['discord']);

      removeFromKeepList(store, 'discord');
      assert.deepEqual(getKeepList(store), []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('gathers grouped RAM Boost overview and safe background suggestions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-ram-ov-'));
    try {
      const store = new Store({ filePath: path.join(tmpDir, 'db.json'), migrateLegacy: false });
      const overview = await getRamBoostOverview({ store });
      assert.ok(overview.memory.totalGb > 0);
      assert.ok(overview.topApps.length > 0);
      assert.ok(overview.topApps.length <= 8);

      const suggestions = await getCleanSuggestions({ store });
      assert.ok(
        suggestions.every(
          (p) => !p.hasWindow && p.memoryMb > 100 && p.pid > 4 && p.pid !== process.pid && p.name.toLowerCase() !== 'node'
        )
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses to close protected processes, pid <= 4, or bot pid', async () => {
    const res = await closeSelectedProcesses([
      { pid: 4, name: 'System', startTime: null, memoryMb: 100 },
      { pid: process.pid, name: 'node', startTime: null, memoryMb: 80 },
      { pid: 999999, name: 'svchost', startTime: null, memoryMb: 200 },
    ]);
    assert.equal(res.closed, 0);
    assert.equal(res.failed, 3);
  });

  it('renders RAM Boost dashboard button and panels cleanly', () => {
    const dash = renderDashboardPanel({
      hostname: 'HOST',
      osVersion: 'Windows 11',
      cpuPercent: 12,
      cpuCount: 8,
      memory: { usedGb: 8, totalGb: 16, usedPercent: 50, freeGb: 8 },
      network: { hasRate: false },
      osUptimeSec: 120,
      storage: [],
      processCount: 100,
      activeTaskCount: 4,
    });
    const kbFlat = dash.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    assert.ok(kbFlat.includes('hf:ram'));

    const boostPanel = renderRamBoostPanel({
      overview: {
        memory: { usedGb: 8, totalGb: 16, usedPercent: 50, freeMb: 8192 },
        topApps: [{ name: 'chrome', displayName: 'Chrome', totalMb: 1200, count: 4, tag: 'App', isProtected: false }],
        elevated: false,
        refreshedAtIst: '1:30 PM',
      },
    });
    assert.match(boostPanel.text, /RAM BOOST/);
    assert.match(boostPanel.text, /Top memory users/);

    const resultPanel = renderRamBoostResultPanel({
      mode: 'quick',
      freedMb: 1250,
      beforeFreeGb: 5.1,
      afterFreeGb: 6.3,
      trimmedCount: 42,
      littleToFree: false,
      timestampIst: '1:31 PM',
    });
    assert.match(resultPanel.text, /QUICK BOOST COMPLETE/);
    assert.match(resultPanel.text, /Windows may reload/);

    const cleanPanel = renderCleanBgPanel({
      items: [{ pid: 1234, name: 'updater', displayName: 'Updater', memoryMb: 180, startTime: '2026-01-01' }],
      selectedKeys: new Set(['1234:2026-01-01']),
      page: 0,
      totalPages: 1,
      keepCount: 0,
    });
    assert.match(cleanPanel.text, /CLEAN BACKGROUND/);

    const topConfirm = renderTopAppCloseConfirmPanel({
      app: { pid: 555, name: 'notepad', displayName: 'Notepad', memoryMb: 120 },
      idx: 0,
    });
    assert.match(topConfirm.text, /unsaved work/);
  });
});
