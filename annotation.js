import { expandGlobSync, existsSync } from "@std/fs";
import { parseMidi } from "midi-file";

function formatTime(seconds) {
  seconds = Math.floor(seconds);
  const s = seconds % 60;
  const m = (seconds - s) / 60;
  const h = (seconds - s - 60 * m) / 3600;
  const ss = String(s).padStart(2, "0");
  const mm = (m > 9 || !h) ? `${m}:` : `0${m}:`;
  const hh = h ? `${h}:` : "";
  return `${hh}${mm}${ss}`;
}

function processMidi(buffer) {
  const parsed = parseMidi(buffer);
  const ppq = parsed.header.ticksPerBeat;
  let totalNotes = 0;
  let lastTick = 0;
  let lastNoteOffTick = 0;
  let fallbackLastTick = 0;
  let currentBpm = 120;
  let firstBpm = 120;
  let firstTempoFound = false;
  let tempoTick = 0;
  let tempoTime = 0;
  const channels = Array.from({ length: 16 }, () => ({
    bankMSB: 0,
    bankLSB: 0,
    programNumber: 0,
    isDrum: false,
    hasNotes: false,
    hasProgramChange: false,
  }));
  for (const track of parsed.tracks) {
    let tick = 0;
    let trackEndTick = 0;
    for (const event of track) {
      tick += event.deltaTime;
      fallbackLastTick = Math.max(fallbackLastTick, tick);
      if (event.type === "setTempo") {
        const bpm = 60000000 / event.microsecondsPerBeat;
        if (!firstTempoFound) {
          firstBpm = bpm;
          firstTempoFound = true;
        }
        const elapsed = tick - tempoTick;
        tempoTime += elapsed / ppq * (60 / currentBpm);
        currentBpm = bpm;
        tempoTick = tick;
      }
      if (event.type === "controller") {
        const ch = event.channel;
        if (ch !== undefined) {
          if (event.controllerType === 0) {
            channels[ch].bankMSB = event.value;
            if (event.value === 120) {
              channels[ch].isDrum = true;
            } else if (event.value === 121) {
              channels[ch].isDrum = false;
            }
          } else if (event.controllerType === 32) {
            channels[ch].bankLSB = event.value;
          }
        }
      }
      if (event.type === "programChange") {
        const ch = event.channel;
        if (ch !== undefined) {
          channels[ch].programNumber = event.programNumber;
          channels[ch].hasProgramChange = true;
        }
      }
      if (event.type === "noteOn") {
        const ch = event.channel;
        if (ch !== undefined) {
          channels[ch].hasNotes = true;
        }
        totalNotes++;
      }
      if (event.type === "endOfTrack") {
        trackEndTick = tick;
      }
      if (event.type === "noteOff") {
        lastNoteOffTick = Math.max(lastNoteOffTick, tick);
      }
    }
    lastTick = Math.max(lastTick, trackEndTick);
  }
  if (lastTick === 0) {
    lastTick = fallbackLastTick;
  }
  const instruments = new Set();
  for (const ch of channels) {
    if (ch.hasNotes) {
      if (ch.hasProgramChange) {
        instruments.add(ch.isDrum ? 128 : ch.programNumber);
      } else {
        instruments.add(0);
      }
    }
  }
  const toSeconds = (tick) =>
    tempoTime + (tick - tempoTick) / ppq * (60 / currentBpm);
  const totalSeconds = toSeconds(lastNoteOffTick || lastTick);
  return {
    totalSeconds,
    noteCount: totalNotes,
    bpm: Math.ceil(firstBpm),
    instruments: Array.from(instruments).sort((a, b) => a - b).join(","),
  };
}

function annotateDir(dir) {
  const midPath = `docs/mid/json/${dir}/list.json`;
  const json = Deno.readTextFileSync(midPath);
  const db = JSON.parse(json);
  // 保持可否は difficulty (ノート数/秒を四捨五入) では決めない。四捨五入で 0
  // になるほどテンポの遅い曲 (0.5 ノート/秒未満のアンビエント等) まで丸ごと消え
  // てしまうため、ノートが実在するか (ノートあり & 長さあり) で判定する。
  const keep = [];
  for (const info of db) {
    const midiFile = "docs/mid/" + info.file;
    console.log(midiFile);
    const buffer = Deno.readFileSync(midiFile);
    const result = processMidi(buffer);
    info.time = formatTime(result.totalSeconds);
    info.difficulty = result.totalSeconds > 0
      ? Math.round(result.noteCount / result.totalSeconds)
      : 0;
    info.bpm = result.bpm;
    info.instruments = result.instruments;
    keep.push(result.noteCount > 0 && result.totalSeconds > 0);
  }
  const filtered = db.filter((_, i) => keep[i]);
  Deno.writeTextFileSync(midPath, JSON.stringify(filtered, null, "\t"));

  // Mirror the MIDI-derived annotations into the parallel MXL tree.
  const mxlPath = `docs/mxl/json/${dir}/list.json`;
  if (!existsSync(mxlPath)) return;
  const mxlDb = JSON.parse(Deno.readTextFileSync(mxlPath));
  const byNum = new Map();
  for (const info of db) { // 全エントリ（difficulty 0 も含む→一致したら従来通り除外）
    const num = info.file.split("/").pop().replace(/\.mid$/, "");
    byNum.set(num, info);
  }
  const mxlFiltered = mxlDb
    .map((info) => {
      const num = info.file.split("/").pop().replace(/\.mxl$/, "");
      const mid = byNum.get(num);
      // MIDI が無い mxl（OpenScore: StringQuartets 全件・Lieder のみ mxl の曲）は
      // 注釈（time/difficulty 等）なしでそのまま残す
      if (!mid) return info;
      if (mid.difficulty <= 0) return null;
      return {
        ...info,
        time: mid.time,
        difficulty: mid.difficulty,
        bpm: mid.bpm,
        instruments: mid.instruments,
      };
    })
    .filter((info) => info);
  Deno.writeTextFileSync(mxlPath, JSON.stringify(mxlFiltered, null, "\t"));
}

for (const file of expandGlobSync("docs/mid/json/*/list.json")) {
  const dir = file.path.split("/").at(-2);
  annotateDir(dir);
}
