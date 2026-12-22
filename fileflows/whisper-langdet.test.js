/**
 * Unit tests for whisper-langdet.js (the FileFlows tracklang wrapper).
 *
 * Runs the script in a Node vm context with stubbed FileFlows globals
 * (Variables, Logger, Flow, System) and asserts on the tracklang command line,
 * the model mutations, and the return codes. Pure JS, no framework:
 *
 *   node whisper-langdet.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const MODEL_BIN = '/opt/whisper/models/ggml-medium-q8_0.bin';
const TRACKLANG_BIN = '/usr/local/bin/tracklang';
const INPUT = '/media/in.mkv';

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log('  ok  ' + name);
    } catch (e) {
        failed++;
        console.log('  FAIL ' + name);
        console.log('       ' + (e && e.message ? e.message : e));
    }
}

function audioTrack(index, language, extra) {
    const t = {
        Deleted: false,
        Index: index,
        Language: language,
        Stream: { Index: index, InputFileIndex: extra && extra.inputFileIndex !== undefined ? extra.inputFileIndex : 0 }
    };
    if (extra) Object.assign(t, extra.fields || {});
    return t;
}

function reportTrack(streamIndex, lang, votes, scores, extra) {
    const t = {
        audio_index: streamIndex,
        stream_index: streamIndex,
        codec: 'flac',
        channels: 2,
        sample_rate: 48000,
        container_language: null,
        container_title: null,
        duration_seconds: 600,
        start_time_seconds: null,
        chunks_analyzed: votes,
        chunks_skipped: 0,
        chunks_failed: 0,
        language: lang,
        track_confidence: null,
        n_votes: votes,
        scores: scores,
        chunks: [],
        decode_error: null
    };
    if (extra) Object.assign(t, extra);
    return t;
}

/**
 * Build a sandbox that captures everything the script does.
 *
 * execute returns queued responses in order; every call is recorded.
 */
function makeSandbox(opts) {
    const o = opts || {};
    const calls = [];
    const logs = { info: [], warn: [], error: [] };
    const model = o.model || { AudioStreams: o.tracks ? o.tracks.slice() : [] };

    const responses = (o.responses || []).slice();

    const flow = {
        WorkingFile: INPUT,
        GetToolPath: function (name) {
            return name === 'tracklang' ? TRACKLANG_BIN : null;
        },
        NewGuid: function () {
            return 'test-guid.wav';
        },
        Execute: function (spec) {
            calls.push(spec);
            const r = responses.length ? responses.shift() : { exitCode: 0, standardOutput: '{}' };
            return r;
        }
    };

    const sandbox = {
        Variables: { FfmpegBuilderModel: model },
        Logger: {
            ILog: function (m) { logs.info.push('' + m); },
            WLog: function (m) { logs.warn.push('' + m); },
            ELog: function (m) { logs.error.push('' + m); }
        },
        Flow: flow,
        System: {
            IO: {
                File: {
                    Exists: function (p) { return o.fileExists === undefined ? p === MODEL_BIN : o.fileExists; }
                },
                Directory: { Delete: function () {} }
            }
        },
        JSON: JSON,
        Math: Math,
        parseInt: parseInt,
        parseFloat: parseFloat,
        isNaN: isNaN,
        console: { log: function () {} }
    };
    vm.createContext(sandbox);
    const src = fs.readFileSync(path.join(__dirname, 'whisper-langdet.js'), 'utf8');
    vm.runInContext(src, sandbox, { filename: 'whisper-langdet.js' });
    return { sandbox: sandbox, calls: calls, logs: logs, model: model };
}

function runScript(sb, params) {
    // Script(TracklangPath, ModelPath, SampleCount, SampleSeconds, SkipEdgePercent,
    //          MinConfidence, SilenceThresholdDb, Threads, OnlyUndefined)
    return sb.sandbox.Script.apply(null, params);
}

const DEFAULT_PARAMS = ['', MODEL_BIN, 5, 30, 20, 0, 0, 0, true];

function params(overrides) {
    const p = DEFAULT_PARAMS.slice();
    for (const k in overrides || {}) p[k] = overrides[k];
    return p;
}

function findTracklangCall(calls) {
    return calls.filter(function (c) {
        return typeof c.command === 'string' && c.command.indexOf('tracklang') !== -1;
    });
}

// Selectors live in a vm realm; deepStrictEqual compares prototypes across
// realms, so round-trip through JSON to get a host-realm array.
function trackSelectors(args) {
    const out = args.filter(function (a, i) { return args[i - 1] === '--track'; });
    return JSON.parse(JSON.stringify(out));
}

// ---------------------------------------------------------------------------
// happy path: OnlyUndefined picks the undefined track, applies 639-2/T codes

test('onlyUndefined selects undefined tracks and applies detected languages', function () {
    const t0 = audioTrack(0, '');
    const t1 = audioTrack(1, 'eng');
    const report = {
        input: INPUT,
        model: MODEL_BIN,
        multilingual: true,
        sample_rate: 16000,
        chunk_seconds: 30,
        max_chunks: 5,
        jobs: 4,
        tracks: [
            reportTrack(0, 'en', 4, [['en', 3.6], ['ja', 0.2]]),
            reportTrack(1, 'fr', 4, [['fr', 3.9]])
        ]
    };
    const sb = makeSandbox({
        tracks: [t0, t1],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    const rc = runScript(sb, params({}));

    assert.strictEqual(rc, 1, 'return code 1 when a track was updated');
    assert.strictEqual(findTracklangCall(sb.calls).length, 1, 'exactly one tracklang call');
    const args = sb.calls[0].argumentList;
    assert.ok(args.indexOf(MODEL_BIN) !== -1, 'model path passed');
    assert.ok(args.indexOf('--format') !== -1 && args.indexOf('json') !== -1, 'json format');
    assert.ok(args.indexOf('--min-confidence') !== -1 && args.indexOf('0') !== -1, 'min-confidence 0');
    assert.ok(args.indexOf('--track') !== -1, 'track selectors passed');
    assert.deepStrictEqual(trackSelectors(args), ['s:0'], 'only the undefined track is selected');
    assert.ok(args.indexOf(INPUT) !== -1, 'working file passed');
    assert.strictEqual(t0.Language, 'eng', '639-2/T applied');
    assert.strictEqual(t0.ForcedChange, true);
    assert.strictEqual(t1.Language, 'eng', 'already-set track untouched');
    assert.ok(!t1.ForcedChange, 'no forced change on untouched track');
});

test('all tracks processed when onlyUndefined is off', function () {
    const t0 = audioTrack(0, '');
    const t1 = audioTrack(1, 'eng');
    const report = { tracks: [reportTrack(0, 'en', 1, [['en', 0.9]]), reportTrack(1, 'fr', 1, [['fr', 0.8]])] };
    const sb = makeSandbox({
        tracks: [t0, t1],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    const rc = runScript(sb, params({ 8: false }));

    assert.strictEqual(rc, 1);
    const args = sb.calls[0].argumentList;
    assert.deepStrictEqual(trackSelectors(args), ['s:0', 's:1']);
    assert.strictEqual(t0.Language, 'eng');
    assert.strictEqual(t1.Language, 'fra');
});

// ---------------------------------------------------------------------------
// parameter forwarding

test('parameters are forwarded to tracklang flags', function () {
    const t0 = audioTrack(0, '');
    const report = { tracks: [reportTrack(0, 'en', 4, [['en', 3.6]])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    runScript(sb, params({ 0: '/custom/tracklang', 2: 3, 3: 45, 4: 35, 6: -40, 7: 4 }));

    const call = sb.calls[0];
    assert.strictEqual(call.command, '/custom/tracklang', 'explicit binary path wins');
    const args = call.argumentList;
    function after(flag) {
        const i = args.indexOf(flag);
        return i === -1 ? null : args[i + 1];
    }
    assert.strictEqual(after('-c'), '3');
    assert.strictEqual(after('--chunk-seconds'), '45');
    assert.strictEqual(after('--skip-edge-percent'), '35');
    assert.strictEqual(after('--silence-db'), '-40');
    assert.strictEqual(after('--threads'), '4');
    assert.strictEqual(after('-m'), MODEL_BIN);
});

test('zero-valued params fall back to defaults', function () {
    const t0 = audioTrack(0, '');
    const report = { tracks: [reportTrack(0, 'en', 4, [['en', 3.6]])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    runScript(sb, params({ 2: 0, 3: 0, 4: 0, 6: 0, 7: 0 }));

    const args = sb.calls[0].argumentList;
    function after(flag) {
        const i = args.indexOf(flag);
        return i === -1 ? null : args[i + 1];
    }
    assert.strictEqual(after('-c'), '5', 'SampleCount 0 -> 5');
    assert.strictEqual(after('--chunk-seconds'), '30', 'SampleSeconds 0 -> 30');
    assert.strictEqual(after('--skip-edge-percent'), '20', 'SkipEdgePercent 0 -> 20');
    assert.strictEqual(after('--silence-db'), '-55', 'SilenceThresholdDb 0 -> -55');
    assert.strictEqual(after('--threads'), null, 'Threads 0 -> flag omitted');
});

test('Edges: skip-edge clamped into [0,45], chunk length floored at 5', function () {
    const t0 = audioTrack(0, '');
    const report = { tracks: [reportTrack(0, 'en', 1, [['en', 0.9]])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    runScript(sb, params({ 3: 2, 4: 99 }));

    const args = sb.calls[0].argumentList;
    function after(flag) {
        const i = args.indexOf(flag);
        return i === -1 ? null : args[i + 1];
    }
    assert.strictEqual(after('--chunk-seconds'), '5', 'chunk seconds below 5 clamps to 5');
    assert.strictEqual(after('--skip-edge-percent'), '45', 'edge percent above 45 clamps to 45');
});

// ---------------------------------------------------------------------------
// outcomes

test('confidence below MinConfidence leaves the track unchanged', function () {
    // en = 1.5 over 4 votes -> 37.5%, gate is 50.
    const t0 = audioTrack(0, '');
    const report = { tracks: [reportTrack(0, 'en', 4, [['en', 1.5], ['de', 0.5]])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    const rc = runScript(sb, params({ 5: 50 }));

    assert.strictEqual(rc, 2, 'no update -> 2');
    assert.strictEqual(t0.Language, '');
    assert.ok(!t0.ForcedChange);
});

test('confidence at the gate boundary is applied', function () {
    // en = 2.0 over 4 votes -> exactly 50%.
    const t0 = audioTrack(0, '');
    const report = { tracks: [reportTrack(0, 'en', 4, [['en', 2.0]])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    const rc = runScript(sb, params({ 5: 50 }));

    assert.strictEqual(rc, 1);
    assert.strictEqual(t0.Language, 'eng');
});

test('no usable votes leaves the track unchanged', function () {
    const t0 = audioTrack(0, '');
    const report = { tracks: [reportTrack(0, null, 0, [])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    const rc = runScript(sb, params({}));

    assert.strictEqual(rc, 2);
    assert.strictEqual(t0.Language, '');
});

test('unmapped whisper language code leaves the track unchanged', function () {
    const t0 = audioTrack(0, '');
    const report = { tracks: [reportTrack(0, 'qq', 4, [['qq', 3.6]])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    const rc = runScript(sb, params({}));

    assert.strictEqual(rc, 2);
    assert.strictEqual(t0.Language, '');
    assert.ok(
        sb.logs.warn.join('\n').toLowerCase().indexOf('qq') !== -1,
        'logs the unmapped code'
    );
});

test('tracklang failure returns -1 and logs stderr', function () {
    const t0 = audioTrack(0, '');
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 1, standardOutput: '', standardError: 'error: load whisper model: boom' }]
    });

    const rc = runScript(sb, params({}));

    assert.strictEqual(rc, -1);
    assert.ok(sb.logs.error.join('\n').indexOf('boom') !== -1, 'stderr surfaced');
    assert.strictEqual(t0.Language, '');
});

test('missing report shape returns -1', function () {
    const t0 = audioTrack(0, '');
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: '{"nope":true}', standardError: '' }]
    });

    const rc = runScript(sb, params({}));

    assert.strictEqual(rc, -1);
    assert.strictEqual(t0.Language, '');
});

test('no qualified tracks: no invocation, return 2', function () {
    const t0 = audioTrack(0, 'eng');
    const t1 = audioTrack(1, 'und');
    t1.Deleted = false;
    const sb = makeSandbox({
        tracks: [audioTrack(0, 'eng'), audioTrack(1, 'eng')],
        responses: []
    });

    const rc = runScript(sb, params({ 8: true }));

    assert.strictEqual(rc, 2);
    assert.strictEqual(sb.calls.length, 0, 'no external calls');
    void t0; void t1;
});

test('deleted and secondary-input tracks are ignored', function () {
    const t0 = audioTrack(0, '', { inputFileIndex: 1 });
    const t1 = audioTrack(1, '', { fields: { Deleted: true } });
    const t2 = audioTrack(2, '');
    const sb = makeSandbox({
        tracks: [t0, t1, t2],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify({ tracks: [reportTrack(2, 'de', 1, [['de', 0.9]])] }), standardError: '' }]
    });

    const rc = runScript(sb, params({}));

    assert.strictEqual(rc, 1);
    const args = sb.calls[0].argumentList;
    assert.deepStrictEqual(trackSelectors(args), ['s:2']);
    assert.strictEqual(t2.Language, 'deu');
    assert.strictEqual(t0.Language, '');
});

test('language already equal to the result is not marked changed', function () {
    const t0 = audioTrack(0, 'eng');
    const report = { tracks: [reportTrack(0, 'en', 4, [['en', 3.6]])] };
    const sb = makeSandbox({
        tracks: [t0],
        responses: [{ exitCode: 0, standardOutput: JSON.stringify(report), standardError: '' }]
    });

    // OnlyUndefined off so the track is processed.
    const rc = runScript(sb, params({ 8: false }));

    assert.strictEqual(rc, 2, 'nothing changed -> 2');
    assert.ok(!t0.ForcedChange, 'no forced change when equal');
});

test('missing model file returns -1 without invoking', function () {
    const t0 = audioTrack(0, '');
    const sb = makeSandbox({
        tracks: [t0],
        fileExists: false,
        responses: []
    });

    const rc = runScript(sb, params({}));

    assert.strictEqual(rc, -1);
    assert.strictEqual(sb.calls.length, 0);
});

// ---------------------------------------------------------------------------

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);