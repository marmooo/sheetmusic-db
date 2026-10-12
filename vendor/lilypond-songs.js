import { expandGlobSync } from "@std/fs";
import { $ } from "zx";

function extractInfo(lyFile, midiFile) {
  const lyPath = lyFile.slice(Deno.cwd().length + 1);
  const info = { ly: lyPath, file: midiFile };
  let titleCounter = 0;
  let subtitleCounter = 0;
  let composerCounter = 0;
  const ly = Deno.readTextFileSync(lyFile);
  ly.split("\n").forEach((line) => {
    const title = line.match(/^\s*title\s*=\s*(.*)/);
    if (title) {
      info[`title${titleCounter}`] = title[1];
      titleCounter += 1;
    }
    const subtitle = line.match(/^\s*subtitle\s*=\s*(.*)/);
    if (subtitle) {
      info[`subtitle${subtitleCounter}`] = subtitle[1];
      subtitleCounter += 1;
    }
    const composer = line.match(/^\s*composer\s*=\s*(.*)/);
    if (composer) {
      info[`composer${composerCounter}`] = composer[1];
      composerCounter += 1;
    }
  });
  return info;
}

const cwd = Deno.cwd();
const indir = cwd + "/lilypond-songs";
Deno.mkdirSync(cwd + "/../docs/mid/lilypond-songs", { recursive: true });
const outDir = Deno.realPathSync(cwd + "/../docs/mid/lilypond-songs");
const list = [];

let i = 1;
for (const infile of expandGlobSync(`${indir}/**/*.ly`)) {
  console.log(infile.path);
  try {
    await $`lilypond ${infile.path}`;
  } catch {
    // skip pdf error
  }
  for (const outfile of expandGlobSync("*.midi")) {
    const fileName = i.toString().padStart(4, "0");
    const midiFile = `lilypond-songs/${fileName}.mid`;
    list.push(extractInfo(infile.path, midiFile));
    console.log(`${outDir}/${fileName}.mid\n`);
    Deno.renameSync(outfile.path, `${outDir}/${fileName}.mid`);
    i += 1;
  }
  for (const outfile of expandGlobSync("*.pdf")) {
    Deno.removeSync(outfile.path);
  }
}
const json = JSON.stringify(list, null, "\t");
Deno.writeTextFileSync("lilypond-songs.json.org", json);
