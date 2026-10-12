import { expandGlobSync } from "@std/fs";
import ABCJS from "abcjs";

Deno.mkdirSync("../docs/mid/tunebook-abc", { recursive: true });
const db = [];
let i = 1;
for (const abcFile of expandGlobSync("tunebook-abc/abc/*.abc")) {
  const name = abcFile.path.split("/").at(-1);
  if (name == "TEMPLATE.abc") continue;
  const text = Deno.readTextFileSync(abcFile.path);
  const abcs = text.split(/^X:/m);
  abcs.forEach((abc) => {
    const xIdMatched = abc.match(/^([0-9]+)/);
    if (xIdMatched) {
      const xId = xIdMatched[1];
      const id = "tunebook-abc/abc/" + name + ":X:" + xId;
      // const qMatched = abc.match(/\nQ:(.*)\n/m);
      // const q = (qMatched) ? qMatched[1] : "1/4=60";
      const tMatched = abc.match(/\nT:(.*)/m);
      const title = tMatched ? tMatched[1] : "";
      // const cMatched = abc.match(/\nC:(.*)/m);
      // const composer = (cMatched) ? cMatched[1] : "";  // TODO: multiple C:
      const bMatched = abc.match(/\nB:(.*)/m);
      const book = bMatched ? bMatched[1] : "";
      const blob = ABCJS.synth.getMidiFile("X:" + abc, {
        midiOutputType: "binary",
      });
      const fileName = i.toString().padStart(4, "0");
      const midiFile = "tunebook-abc/" + fileName + ".mid";
      Deno.writeFileSync("../docs/mid/" + midiFile, blob[0]);
      const info = {
        id: id,
        title: title,
        source: book,
        file: midiFile,
      };
      db.push(info);
      i += 1;
    }
  });
}
Deno.writeTextFileSync("tunebook-abc.json", JSON.stringify(db, null, "\t"));
