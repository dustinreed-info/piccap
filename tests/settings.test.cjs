const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const markup = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'frontend/js/ui.js'), 'utf8')
  .replace(/^import packageJSON from .*;\r?\n/, '');
const servicecalls = fs.readFileSync(path.join(root, 'frontend/js/servicecalls.js'), 'utf8');

// Exercise the real UI and service callbacks with an in-memory Luna service.
// Network contributor lookups and startup timers are excluded from settings tests.
function app(clock = Date) {
  const elements = new Map();
  const requests = [];
  const context = {
    Date: clock,
    packageJSON: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')),
    console: { log() {}, error() {} },
    require(name) {
      assert.equal(name, 'core-js/stable');
    },
    XMLHttpRequest: function MockXHR() {
      this.open = () => {};
      this.send = () => {};
    },
    addEventListener() {},
    document: {
      getElementById(id) {
        if (!elements.has(id)) {
          assert.ok(markup.includes(`id="${id}"`), `unknown control ${id}`);
          const select = markup.match(new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`));
          const options = select ? Array.from(select[1].matchAll(/<option value="([^"]+)"/g), (match) => ({ value: match[1] })) : [];
          elements.set(id, {
            value: options.length ? options[0].value : '',
            checked: false,
            options,
            style: { display: 'none' },
          });
        }
        return elements.get(id);
      },
    },
    webOS: {
      service: {
        request(uri, request) {
          assert.equal(uri, 'luna://org.webosbrew.piccap.service');
          requests.push(request);
        },
      },
    },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(ui, context, { filename: 'ui.js' });
  vm.runInContext(servicecalls, context, { filename: 'servicecalls.js' });

  return {
    element: context.document.getElementById,
    status() {
      context.getStatus();
      const request = requests.pop();
      assert.equal(request.method, 'status');
      return request;
    },
    load(overrides = {}) {
      context.serviceReload();
      const request = requests.pop();
      assert.equal(request.method, 'getSettings');
      request.onSuccess({
        returnValue: true,
        address: '127.0.0.1',
        'unix-socket': false,
        port: 19400,
        priority: 150,
        width: 320,
        height: 180,
        fps: 30,
        quirks: 0,
        ...overrides,
      });
    },
    trySave() {
      context.serviceSaveSettings();
      return requests.pop();
    },
    save() {
      context.serviceSaveSettings();
      const request = requests.pop();
      assert.equal(request.method, 'setSettings');
      return request.parameters;
    },
  };
}

test('loading custom dimensions reveals manual inputs and preserves them on save', () => {
  const page = app();
  page.load({ width: 128, height: 72 });
  assert.equal(page.element('selectSettingsResolution').value, 'manual');
  assert.equal(page.element('manualres').style.display, 'inline');
  const saved = page.save();
  assert.equal(saved.width, 128);
  assert.equal(saved.height, 72);
});

test('matching pixel area does not replace a custom aspect ratio with a preset', () => {
  const page = app();
  page.load({ width: 240, height: 240 }); // Same area as 320x180.
  assert.equal(page.element('selectSettingsResolution').value, 'manual');
  const saved = page.save();
  assert.equal(saved.width, 240);
  assert.equal(saved.height, 240);
});

test('loading a preset after manual settings hides manual fields again', () => {
  const page = app();
  page.load({ width: 128, height: 72 });
  page.load({ width: 256, height: 144 });
  assert.equal(page.element('selectSettingsResolution').value, '256x144');
  assert.equal(page.element('manualres').style.display, 'none');
  const saved = page.save();
  assert.equal(saved.width, 256);
  assert.equal(saved.height, 144);
});

test('each existing capture preset survives a load-save cycle', () => {
  for (const [width, height] of [[320, 180], [256, 144], [192, 108], [128, 78]]) {
    const page = app();
    page.load({ width, height });
    assert.equal(page.element('selectSettingsResolution').value, `${width}x${height}`);
    const saved = page.save();
    assert.equal(saved.width, width);
    assert.equal(saved.height, height);
  }
});

test('custom local socket paths survive settings reload and save', () => {
  const page = app();
  page.load({ address: '/tmp/custom-hyperhdr.sock', 'unix-socket': true });
  assert.equal(page.element('selectSettingsSocket').value, 'manual');
  assert.equal(page.element('manualsocket').style.display, 'inline');
  assert.equal(page.element('txtInputSettingsSocketPath').value, '/tmp/custom-hyperhdr.sock');
  assert.equal(page.element('txtInputSettingsAddress').value, '127.0.0.1');
  const saved = page.save();
  assert.equal(saved.address, '/tmp/custom-hyperhdr.sock');
  assert.equal(saved['unix-socket'], true);
});

test('relative socket paths without a slash survive reload and save', () => {
  const page = app();
  page.load({ address: 'custom.sock', 'unix-socket': true });
  assert.equal(page.element('txtInputSettingsSocketPath').value, 'custom.sock');
  assert.equal(page.save().address, 'custom.sock');
});

test('the HyperHDR socket preset remains selectable', () => {
  const page = app();
  page.load({ address: '/tmp/hyperhdr-domain', 'unix-socket': true });
  assert.equal(page.element('selectSettingsSocket').value, 'hyperhdr');
  assert.equal(page.element('manualsocket').style.display, 'none');
  assert.equal(page.save().address, '/tmp/hyperhdr-domain');
});

test('an unset address loads the local TCP default without throwing', () => {
  const page = app();
  page.load({ address: undefined });
  assert.equal(page.element('txtInputSettingsAddress').value, '127.0.0.1');
  assert.equal(page.save().address, '127.0.0.1');
});

test('loading settings clears stale capture quirks', () => {
  const page = app();
  page.load({ quirks: 0x102 });
  assert.equal(page.element('checkSettingsQUIRK_DILE_VT_NO_FREEZE_CAPTURE').checked, true);
  assert.equal(page.element('checkSettingsQUIRK_VTCAPTURE_FORCE_CAPTURE').checked, true);
  page.load({ quirks: 0 });
  assert.equal(page.element('checkSettingsQUIRK_DILE_VT_NO_FREEZE_CAPTURE').checked, false);
  assert.equal(page.element('checkSettingsQUIRK_VTCAPTURE_FORCE_CAPTURE').checked, false);
  assert.equal(page.save().quirks, 0);
});

test('capture quirks without a control survive a save', () => {
  const page = app();
  page.load({ quirks: 0x16A });
  page.element('checkSettingsQUIRK_VTCAPTURE_FORCE_CAPTURE').checked = false;
  assert.equal(page.save().quirks, 0x6A);
  page.load({ quirks: 0 });
  assert.equal(page.save().quirks, 0);
});

test('nothing is saved before the settings are loaded', () => {
  const page = app();
  assert.equal(page.trySave(), undefined);
  page.load();
  assert.equal(page.trySave().method, 'setSettings');
});

const capture = {
  returnValue: true, isRunning: true, framerate: 49.97, deliveries: 240,
  waitAverageUs: 1900, videoAverageUs: 350, blankAverageUs: 150,
  uiAverageUs: 5000, alphaAverageUs: 13000, convertAverageUs: 0,
  processAverageUs: 40, sendAverageUs: 1450, releaseAverageUs: 10,
  uiReadsLast60: 60, overBudgetLast60: 58,
};

test('capture timing separates waiting from work and preserves the service frame budget', () => {
  const page = app();
  page.status().onSuccess(capture);
  assert.equal(page.element('captureTiming').style.display, 'block');
  assert.equal(page.element('timingWork').textContent, '20.00 ms work');
  assert.equal(page.element('timingWait').textContent, '1.90 ms waiting');
  assert.equal(page.element('timeVideo').textContent, '0.50 ms');
  assert.equal(page.element('timeSend').textContent, '1.50 ms');
  assert.equal(page.element('barAlpha').style.width, '65%');
  assert.equal(page.element('timingLead').textContent, 'UI + alpha · 65% of work');
  assert.equal(page.element('timingBudget').textContent, '58 over budget');
  assert.equal(page.element('timingReads').textContent, '60 UI reads');
  assert.equal(page.element('txtInfoFPS').textContent, '49.97');
});

test('largest workload clears when three or fewer frames exceed budget', () => {
  const page = app();
  page.status().onSuccess({ ...capture, convertAverageUs: 30000, overBudgetLast60: 4 });
  assert.equal(page.element('timingLead').textContent, 'Conversion · 60% of work');
  page.status().onSuccess({ ...capture, overBudgetLast60: 3 });
  assert.equal(page.element('timingLead').textContent, 'Last 60 frames');
});

test('stopped, older or incomplete responses clear the last timing sample', () => {
  const page = app();
  for (const fields of [{ isRunning: false }, { returnValue: false }, { framerate: 0 },
    { alphaAverageUs: undefined }, { uiReadsLast60: 61 }, { waitAverageUs: -1 }]) {
    page.status().onSuccess(capture);
    page.status().onSuccess({ ...capture, ...fields });
    assert.equal(page.element('captureTiming').style.display, 'none');
  }
  page.status().onSuccess(capture);
  page.status().onFailure({ errorCode: 1 });
  assert.equal(page.element('captureTiming').style.display, 'none');
});

test('optional transparency and budget counters describe the active capture window', () => {
  const page = app();
  const status = { ...capture, frameBudgetUs: 16666, alphaChecksLast60: 60, transparentLast60: 59,
    videoRunning: true, videoBackend: 'libvtcapture_backend.so' };
  page.status().onSuccess(status);
  assert.equal(page.element('timingClear').textContent, '59 of 60 overlays clear');
  assert.equal(page.element('timingBudget').textContent, '58 over 16.67 ms');
  assert.equal(page.element('txtInfoVideo').textContent, 'Capturing with vtcapture');
  page.status().onSuccess({ ...status, transparentLast60: 61, frameBudgetUs: 0 });
  assert.equal(page.element('timingClear').textContent, '');
  assert.equal(page.element('timingBudget').textContent, '58 over budget');
  page.status().onSuccess(capture);
  assert.equal(page.element('timingClear').textContent, '');
});

test('a stopped delivery counter expires and recovers without invalidating slow captures', () => {
  let now = 1000;
  const page = app({ now: () => now });
  function update(data) {
    page.status().onSuccess(data);
    return page.element('captureTiming').style.display;
  }
  assert.equal(update(capture), 'block');
  now += 4000;
  assert.equal(update(capture), 'block');
  now += 4000;
  assert.equal(update(capture), 'none');
  const slow = { ...capture, deliveries: 60, framerate: 5 };
  assert.equal(update(slow), 'block');
  now += 12000;
  assert.equal(update(slow), 'block');
  now += 12000;
  assert.equal(update(slow), 'none');
  assert.equal(update({ ...slow, deliveries: 120 }), 'block');
});

test('last slowdown remains separate from the live rate and clears with older replies', () => {
  const page = app();
  const dip = { ...capture, longestGapUs: 102000, framerate: 18.58, convertAverageUs: 37000 };
  const lastSlowdown = { trigger: 1, windows: [capture, dip, capture] };
  page.status().onSuccess({ ...capture, lastSlowdown });
  const note = page.element('timingIncident');
  assert.equal(note.style.display, 'block');
  assert.equal(note.textContent, 'Last dip · 18.58 fps · 102 ms peak gap · Conversion 37.0 ms avg');
  assert.equal(page.element('txtInfoFPS').textContent, '49.97');
  for (const history of [null, {}, { ...lastSlowdown, trigger: 99 },
    { trigger: 1, windows: [capture, { ...dip, waitAverageUs: -1 }] }]) {
    page.status().onSuccess({ ...capture, lastSlowdown: history });
    assert.equal(note.style.display, 'none');
    assert.equal(note.textContent, '');
  }
});
