import { expandGlobSync } from "@std/fs";
import ABCJS from "abcjs";

Deno.mkdirSync("../docs/mid/ABC_TuneBooks", { recursive: true });
const db = [];
let i = 1;
for (const abcFile of expandGlobSync("ABC_TuneBooks/*.abc")) {
  const text = Deno.readTextFileSync(abcFile.path);
  const abcs = text.split(/^X:/m);
  abcs.forEach((abc) => {
    const xIdMatched = abc.match(/^([0-9]+)/);
    if (xIdMatched) {
      const xId = xIdMatched[1];
      const id = "ABC_TuneBooks/" + abcFile.path.split("/").at(-1) + ":X:" +
        xId;
      // const qMatched = abc.match(/\nQ:(.*)\n/m);
      // const q = (qMatched) ? qMatched[1] : "1/4=60";
      const tMatched = abc.match(/\nT:(.*)/m);
      const title = tMatched ? tMatched[1] : "";
      // const cMatched = abc.match(/\nC:(.*)/m);
      // const composer = (cMatched) ? cMatched[1] : "";  // TODO: multiple C:
      // if (composer != "") console.log(composer);
      const sMatched = abc.match(/\nS:(.*)/m);
      const source = sMatched ? sMatched[1] : ""; // TODO: multiple S:
      const fMatched = abc.match(/\nF:(.*)/m);
      const file = fMatched ? fMatched[1] : ""; // TODO: multiple F:
      const bMatched = abc.match(/\nB:(.*)/m);
      const book = bMatched ? bMatched[1] : "";
      let jsonSource;
      if (file == "") {
        jsonSource = source;
      } else {
        jsonSource = file;
      }
      const blob = ABCJS.synth.getMidiFile("X:" + abc, {
        midiOutputType: "binary",
      });
      const fileName = i.toString().padStart(4, "0");
      const midiFile = "ABC_TuneBooks/" + fileName + ".mid";
      Deno.writeFileSync("../docs/mid/" + midiFile, blob[0]);
      const info = {
        id: id,
        title: title,
        opus: book,
        source: jsonSource,
        file: midiFile,
      };
      db.push(info);
      i += 1;
    }
  });
}
db.forEach((info) => {
  if (info.id.includes("Malchair")) {
    info.opus = "John Malchair's Third Collection of Tunes";
  }
});
Deno.writeTextFileSync("ABC_TuneBooks.json", JSON.stringify(db, null, "\t"));
