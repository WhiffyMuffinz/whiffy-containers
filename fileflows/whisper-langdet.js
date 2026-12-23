/**
 * @description Detects the spoken language of every audio track using tracklang (whisper-rs, language detection only, no transcription). One tracklang process decodes and samples all qualifying tracks in a single pass; tracklang combines per-chunk results with a confidence-weighted vote, and the winning language is written to the FFmpeg Builder model as an ISO 639-2/T code (eng, fra, deu...). Silent chunks are skipped by tracklang. A confidence gate (MinConfidence) is re-applied here from the reported per-language vote weights. Must be used inside an FFmpeg Builder flow, after "FFmpeg Builder: Start" and before the Executor.
 * @param {string} Tracklang Optional path to the tracklang binary. Blank = use a "tracklang" Tool if configured, else "tracklang" from PATH
 * @param {string} ModelPath Path to the whisper ggml model. Blank = /opt/whisper/models/ggml-medium-q8_0.bin
 * @param {int} SampleCount Max samples per track (default 5)
 * @param {int} SampleSeconds Length of each sample in seconds (default 30, whisper only looks at the first 30s anyway; min 5)
 * @param {int} SkipEdgePercent Percent of the duration to skip at the start and end when sampling (default 20, max 45)
 * @param {int} MinConfidence Minimum confidence (0-100) required to apply a result. Confidence = winning weighted votes / usable samples. 0 = always apply
 * @param {int} SilenceThresholdDb Samples with a mean volume below this (dB) are skipped as silent. 0 = default of -55
 * @param {int} Threads Threads for tracklang inference (--threads). 0 = tracklang default
 * @param {bool} OnlyUndefined Only process tracks with a blank/und language. If off, every audio track is checked and overwritten
 * @output Language was detected and updated for one or more audio tracks
 * @output No tracks were updated (nothing qualified, detection failed, or confidence was too low)
 */
function Script(Tracklang, ModelPath, SampleCount, SampleSeconds, SkipEdgePercent, MinConfidence, SilenceThresholdDb, Threads, OnlyUndefined)
{
    let model = Variables.FfmpegBuilderModel;
    if (!model)
    {
        Logger.ELog('No FfmpegBuilderModel found, this script must be used inside a FFmpeg Builder flow');
        return -1;
    }
    if (!model.AudioStreams || model.AudioStreams.length === 0)
    {
        Logger.ILog('No audio streams in the model');
        return 2;
    }

    // ---------- parameters / defaults ----------
    function intOr(value, fallback)
    {
        let n = parseInt('' + value, 10);
        return (isNaN(n) || n === 0) ? fallback : n;
    }
    let sampleCount = Math.max(1, intOr(SampleCount, 5));
    let sampleSeconds = Math.max(5, intOr(SampleSeconds, 30));
    let edgePct = Math.min(45, Math.max(0, intOr(SkipEdgePercent, 20)));
    let silenceDb = intOr(SilenceThresholdDb, -55);
    let minConfidence = parseInt('' + MinConfidence, 10);
    if (isNaN(minConfidence) || minConfidence < 0) minConfidence = 0;
    let threads = parseInt('' + Threads, 10);
    if (isNaN(threads) || threads < 0) threads = 0;
    let onlyUndefined = (OnlyUndefined === true || ('' + OnlyUndefined).toLowerCase() === 'true');

    let modelPath = ('' + (ModelPath || '')).trim();
    if (!modelPath) modelPath = '/opt/whisper/models/ggml-medium-q8_0.bin';
    if (!System.IO.File.Exists(modelPath))
    {
        Logger.ELog('Whisper model not found: ' + modelPath);
        return -1;
    }

    function getToolPath(name, fallback)
    {
        try { if (typeof Flow.GetToolPath === 'function') { let p = Flow.GetToolPath(name); if (p) return p; } } catch (e) {}
        try { if (typeof Flow.GetToolExecutablePath === 'function') { let p = Flow.GetToolExecutablePath(name); if (p) return p; } } catch (e) {}
        return fallback;
    }
    let tracklang = ('' + (Tracklang || '')).trim();
    if (!tracklang) tracklang = getToolPath('tracklang', 'tracklang');

    let inputFile = Flow.WorkingFile;
    if (!inputFile)
    {
        Logger.ELog('No WorkingFile set, this script must be used inside a FFmpeg Builder flow');
        return -1;
    }

    // ---------- whisper (ISO 639-1) -> ISO 639-2/T ----------
    let LANG = {
        en:'eng', zh:'zho', de:'deu', es:'spa', ru:'rus', ko:'kor', fr:'fra', ja:'jpn', pt:'por', tr:'tur',
        pl:'pol', ca:'cat', nl:'nld', ar:'ara', sv:'swe', it:'ita', id:'ind', hi:'hin', fi:'fin', vi:'vie',
        he:'heb', uk:'ukr', el:'ell', ms:'msa', cs:'ces', ro:'ron', da:'dan', hu:'hun', ta:'tam', no:'nor',
        th:'tha', ur:'urd', hr:'hrv', bg:'bul', lt:'lit', la:'lat', mi:'mri', ml:'mal', cy:'cym', sk:'slk',
        te:'tel', fa:'fas', lv:'lav', bn:'ben', sr:'srp', az:'aze', sl:'slv', kn:'kan', et:'est', mk:'mkd',
        br:'bre', eu:'eus', is:'isl', hy:'hye', ne:'nep', mn:'mon', bs:'bos', kk:'kaz', sq:'sqi', sw:'swa',
        gl:'glg', mr:'mar', pa:'pan', si:'sin', km:'khm', sn:'sna', yo:'yor', so:'som', af:'afr', oc:'oci',
        ka:'kat', be:'bel', tg:'tgk', sd:'snd', gu:'guj', am:'amh', yi:'yid', lo:'lao', uz:'uzb', fo:'fao',
        ht:'hat', ps:'pus', tk:'tuk', nn:'nno', mt:'mlt', sa:'san', lb:'ltz', my:'mya', bo:'bod', tl:'tgl',
        mg:'mlg', as:'asm', tt:'tat', haw:'haw', ln:'lin', ha:'hau', ba:'bak', jw:'jav', su:'sun', yue:'yue'
    };

    // ---------- qualifying tracks ----------
    let qualified = [];
    for (let t = 0; t < model.AudioStreams.length; t++)
    {
        let track = model.AudioStreams[t];
        if (track.Deleted)
            continue;

        let src = track.Stream;
        let streamIndex = (src && src.Index !== undefined && src.Index !== null) ? src.Index : track.Index;
        let inputIdx = (src && src.InputFileIndex) ? src.InputFileIndex : 0;
        let label = 'Audio #' + t + ' (stream 0:' + streamIndex + ')';

        if (inputIdx !== 0)
        {
            Logger.ILog(label + ': belongs to an additional input file, skipping');
            continue;
        }

        let existing = track.Language ? ('' + track.Language).toLowerCase().trim() : '';
        let isUndefined = (existing === '' || existing === 'und' || existing === 'unk' || existing === 'unknown');
        if (onlyUndefined && !isUndefined)
        {
            Logger.ILog(label + ': language already set to "' + existing + '", skipping');
            continue;
        }

        qualified.push({ track: track, streamIndex: streamIndex, label: label, existing: existing });
    }

    if (qualified.length === 0)
    {
        Logger.ILog('No audio tracks qualify for language detection');
        return 2;
    }

    // ---------- one tracklang pass over all qualifying tracks ----------
    // --min-confidence 0: tracklang keeps every analyzed chunk in the vote; the
    // script-side MinConfidence gate below re-applies the old threshold on the
    // winner's share of votes, exactly like the retired per-sample script.
    let args = [ '-m', modelPath, '--format', 'json', '--min-confidence', '0',
        '-c', '' + sampleCount,
        '--chunk-seconds', '' + sampleSeconds,
        '--skip-edge-percent', '' + edgePct ];
    // Single --silence-db=<n> argument: older tracklang clap builds reject the
    // spaced form because a bare "-55" token looks like a flag.
    args.push(`--silence-db=${silenceDb}`);
    if (threads > 0) args.push('--threads', '' + threads);
    for (let i = 0; i < qualified.length; i++)
        args.push('--track', 's:' + qualified[i].streamIndex);
    args.push(inputFile);

    let proc;
    try
    {
        proc = Flow.Execute({ command: tracklang, argumentList: args });
    }
    catch (e)
    {
        Logger.ELog('tracklang could not be started (' + tracklang + '): ' + e);
        return -1;
    }
    if (!proc || proc.exitCode !== 0)
    {
        let tail = proc ? ('' + (proc.standardError || proc.standardOutput || '')).slice(-400) : 'no result';
        Logger.ELog('tracklang failed (exit ' + (proc ? proc.exitCode : '?') + '): ' + tail);
        return -1;
    }

    let report;
    try
    {
        let out = '' + (proc.standardOutput || '');
        let first = out.indexOf('{');
        let last = out.lastIndexOf('}');
        if (first === -1 || last <= first) throw new Error('no JSON object in output');
        report = JSON.parse(out.slice(first, last + 1));
    }
    catch (e)
    {
        Logger.ELog('could not parse tracklang JSON report: ' + e);
        return -1;
    }
    if (!report || !report.tracks || !report.tracks.length)
    {
        Logger.ELog('tracklang report has no tracks');
        return -1;
    }

    let reportByStream = {};
    for (let i = 0; i < report.tracks.length; i++)
    {
        let rt = report.tracks[i];
        if (rt && rt.stream_index !== undefined && rt.stream_index !== null)
            reportByStream['' + rt.stream_index] = rt;
    }

    // ---------- apply results ----------
    let updated = 0;

    for (let i = 0; i < qualified.length; i++)
    {
        let q = qualified[i];
        let rt = reportByStream['' + q.streamIndex];
        if (!rt)
        {
            Logger.WLog(q.label + ': tracklang report has no entry for this stream, leaving language unchanged');
            continue;
        }

        let analyzed = (rt.chunks_analyzed !== undefined) ? rt.chunks_analyzed : 0;
        let skipped = (rt.chunks_skipped !== undefined) ? rt.chunks_skipped : 0;
        let failed = (rt.chunks_failed !== undefined) ? rt.chunks_failed : 0;
        let votes = (rt.n_votes !== undefined) ? rt.n_votes : 0;

        let winner = rt.language ? ('' + rt.language).toLowerCase() : '';
        if (!winner || votes <= 0)
        {
            Logger.WLog(q.label + ': no usable samples (' + analyzed + ' analyzed, ' + skipped + ' silent, ' + failed + ' failed), leaving language unchanged');
            continue;
        }

        // Confidence = winner's weighted votes over usable samples (0..1), same
        // formula as the retired script; recompute here because tracklang's own
        // track_confidence uses a different normalisation.
        let weight = null;
        let scores = rt.scores || [];
        for (let s = 0; s < scores.length; s++)
        {
            let pair = scores[s];
            if (pair && pair.length === 2 && ('' + pair[0]).toLowerCase() === winner)
            {
                weight = parseFloat(pair[1]);
                break;
            }
        }
        if (weight === null || isNaN(weight))
        {
            Logger.WLog(q.label + ': winner "' + winner + '" has no vote weight in the report, leaving language unchanged');
            continue;
        }
        let confidence = weight / votes;
        let tally = [];
        for (let s = 0; s < scores.length; s++)
        {
            let pair = scores[s];
            if (pair && pair.length === 2)
                tally.push(('' + pair[0]).toLowerCase() + '=' + parseFloat(pair[1]).toFixed(2));
        }
        Logger.ILog(q.label + ': ' + analyzed + ' sample(s) analyzed, ' + skipped + ' silent, ' + failed + ' failed; weighted votes [' + tally.join(', ') + '] -> ' + winner + ' (confidence ' + Math.round(confidence * 100) + '%)');

        if (confidence * 100 < minConfidence)
        {
            Logger.WLog(q.label + ': confidence below ' + minConfidence + '%, leaving language unchanged');
            continue;
        }

        let code = LANG[winner];
        if (!code)
        {
            Logger.WLog(q.label + ': no ISO 639-2 mapping for whisper code "' + winner + '", leaving language unchanged');
            continue;
        }

        if (q.existing !== code)
        {
            Logger.ILog(q.label + ': language "' + (q.existing || 'none') + '" -> "' + code + '"');
            q.track.Language = code;
            q.track.ForcedChange = true;
            updated++;
        }
        else
        {
            Logger.ILog(q.label + ': language already "' + code + '"');
        }
    }

    if (updated === 0)
    {
        Logger.ILog('No audio track languages were changed');
        return 2;
    }

    Logger.ILog('Updated language on ' + updated + ' audio track(s) in the FFmpeg Builder model');
    return 1;
}
