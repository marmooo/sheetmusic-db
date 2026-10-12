/** smf.ts — 極小の SMF (Standard MIDI File) リーダ/ライタ。
 *
 * LilyPond は 1 ファイルに複数の \score があると `<base>.midi`,
 * `<base>-1.midi`, ... とスコア単位で出力する（k130 の 4 楽章など）。
 * 本ツールはそれを 1 つの .mid に連結するための道具。
 *
 * 連結規則:
 *   - 後続ファイルの全イベントを「前のファイルの全トラックの最大 tick」分だけ
 *     シフトして追加する。テンポ/拍子/調号は tempo map として最初のトラックに
 *     合流させる（format 1 では tempo map は先頭トラックにあるべきという慣習に
 *     従うため。timidity/fluidsynth/ブラウザ両対応）。
 *   - EOT (FF 2F) は各トラック末尾に 1 個だけ付ける。
 *
 * これは「そのまま読める 1 ファイル」を作るための最小限の実装で、
 * MIDI コンテンツ（音価・テンポ）は一切変更しない。
 */

export interface SmfEvent {
  /** 絶対 tick。bytes はステータスバイトから始まるイベント本体（デルタ除く）。 */
  tick: number;
  bytes: number[];
}

export interface Smf {
  format: number;
  division: number;
  tracks: SmfEvent[][];
}

class Reader {
  pos = 0;
  constructor(private d: Uint8Array) {}
  u8(): number {
    return this.d[this.pos++];
  }
  /** variable-length quantity */
  varlen(): number {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.u8();
      v = (v << 7) | (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    throw new Error("varlen too long");
  }
  bytes(n: number): number[] {
    const out = Array.from(this.d.subarray(this.pos, this.pos + n));
    this.pos += n;
    return out;
  }
  ascii(n: number): string {
    const s = new TextDecoder("ascii").decode(this.d.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }
  get eof(): boolean {
    return this.pos >= this.d.length;
  }
}

/** 1 データバイトを要するステータス (Cn/Dn) を除く長さ。 */
function dataLength(status: number): number {
  const hi = status & 0xf0;
  if (hi === 0xc0 || hi === 0xd0) return 1;
  if (status >= 0xf4) return 0; // system common/realtime (0xF4-0xFE)
  return 2;
}

export function parseSmf(buf: Uint8Array): Smf {
  const r = new Reader(buf);
  if (r.ascii(4) !== "MThd") throw new Error("not a MIDI file (no MThd)");
  const hlen = (r.u8() << 24) | (r.u8() << 16) | (r.u8() << 8) | r.u8();
  const format = (r.u8() << 8) | r.u8();
  const ntrks = (r.u8() << 8) | r.u8();
  const division = (r.u8() << 8) | r.u8();
  r.pos += hlen - 6;

  const tracks: SmfEvent[][] = [];
  while (!r.eof && tracks.length < ntrks) {
    if (r.pos + 8 > buf.length) break;
    const cid = r.ascii(4);
    const len = (r.u8() << 24) | (r.u8() << 16) | (r.u8() << 8) | r.u8();
    const end = r.pos + len;
    if (cid !== "MTrk") {
      r.pos = end;
      continue;
    }
    const events: SmfEvent[] = [];
    let tick = 0;
    let running = -1;
    while (r.pos < end) {
      tick += r.varlen();
      let status = r.u8();
      if (status < 0x80) {
        // ランニングステータス: 先行ステータスを再利用し、読み取ったバイトは
        // データの先頭として扱って位置を戻す。
        if (running < 0) throw new Error("running status without prior status");
        status = running;
        r.pos--;
      } else if (status < 0xf0) {
        running = status;
      } else {
        // システムメッセージはランニングステータスを解除する。
        running = -1;
      }
      if (status === 0xff) {
        // メタイベント: type(1) + 長さ(VLQ) + データ。長さは VLQ で再符号化する。
        const type = r.u8();
        const ln = r.varlen();
        events.push({ tick, bytes: [0xff, type, ...packVarlen(ln), ...r.bytes(ln)] });
      } else if (status === 0xf0 || status === 0xf7) {
        // SysEx: 長さ(VLQ) + データ。
        const ln = r.varlen();
        events.push({ tick, bytes: [status, ...packVarlen(ln), ...r.bytes(ln)] });
      } else {
        events.push({ tick, bytes: [status, ...r.bytes(dataLength(status))] });
      }
    }
    r.pos = end;
    tracks.push(events);
  }
  return { format, division, tracks };
}

/** src を dst 末尾へコピーする。
 *
 * `dst.push(...src)` / `fn(...src)` のように展開構文で積むと、src の要素数が
 * 数十万を超えたところで `RangeError: Maximum call stack size exceeded` になる
 * （実測: BWV1030 ほか多スコア連結時の writeSmf）。大きく成りうる配列は必ず
 * このループ経由で積むこと。 */
function pushInto<T>(dst: T[], src: ArrayLike<T>): void {
  for (let i = 0; i < src.length; i++) dst.push(src[i]);
}

function packVarlen(v: number): number[] {
  const stack = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    stack.push((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return stack.reverse();
}

function trackMaxTick(ev: SmfEvent[]): number {
  let m = 0;
  for (const e of ev) if (e.tick > m) m = e.tick;
  return m;
}

/** 複数の Smf を 1 つに連結する。division が異なるファイルは連結できない。 */
export function concatSmf(files: Smf[]): Smf {
  const usable = files.filter((f) => f.tracks.some((t) => t.length > 0));
  if (usable.length === 0) throw new Error("no usable MIDI input");
  const division = usable[0].division;
  for (const f of usable) {
    if (f.division !== division) {
      throw new Error(`division mismatch: ${f.division} != ${division}`);
    }
  }

  // 先頭トラック: 全ファイルの track0 (tempo map 等) をシフトして集約。
  const conductor: SmfEvent[] = [];
  const others: SmfEvent[][] = [];
  let offset = 0;
  for (const f of usable) {
    let fileMax = 0;
    for (const t of f.tracks) fileMax = Math.max(fileMax, trackMaxTick(t));
    f.tracks.forEach((t, i) => {
      const shifted = t
        .filter((e) => !isEot(e))
        .map((e) => ({ tick: e.tick + offset, bytes: e.bytes }));
      if (i === 0) pushInto(conductor, shifted);
      else if (shifted.length) others.push(shifted);
    });
    offset += fileMax;
  }

  const eot = (tick: number): SmfEvent => ({ tick, bytes: [0xff, 0x2f, 0x00] });
  const tracks: SmfEvent[][] = [];
  const sortedConductor = conductor.sort((a, b) => a.tick - b.tick);
  tracks.push([...sortedConductor, eot(offset)]);
  for (const t of others) tracks.push([...t, eot(trackMaxTick(t))]);
  return { format: 1, division, tracks };
}

function isEot(e: SmfEvent): boolean {
  return e.bytes[0] === 0xff && e.bytes[1] === 0x2f;
}

export function writeSmf(smf: Smf): Uint8Array {
  const chunks: number[] = [];
  const push = (...b: number[]) => pushInto(chunks, b);
  const pushVar = (v: number) => push(...packVarlen(v));
  // MThd
  push(0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6);
  push((smf.format >> 8) & 0xff, smf.format & 0xff);
  const n = smf.tracks.length;
  push((n >> 8) & 0xff, n & 0xff);
  push((smf.division >> 8) & 0xff, smf.division & 0xff);

  for (const t of smf.tracks) {
    const body: number[] = [];
    let last = 0;
    for (const e of t) {
      const dt = Math.max(0, e.tick - last);
      last = Math.max(last, e.tick);
      pushInto(body, packVarlen(dt));
      pushInto(body, e.bytes);
    }
    push(0x4d, 0x54, 0x72, 0x6b);
    const len = body.length;
    push((len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff);
    pushInto(chunks, body);
  }
  return new Uint8Array(chunks);
}

/** note-on イベント数（velocity>0 の 0x9n）。MIDI が中身を持つかの判定用。 */
export function countNoteOns(smf: Smf): number {
  let n = 0;
  for (const t of smf.tracks) {
    for (const ev of t) {
      const st = ev.bytes[0];
      if (st >= 0x90 && st <= 0x9f && ev.bytes[2] > 0) n++;
    }
  }
  return n;
}
