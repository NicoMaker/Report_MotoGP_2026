// node server.js -> http://localhost:3000
// Serve il sito e tiene aggiornati i JSON in data/<tipo>/ (dall'API ufficiale MotoGP) ogni REFRESH_MIN minuti (default 15)
const http = require("http"),
  fs = require("fs"),
  path = require("path");
const MGP = require("./js/api.js");
const PORT = process.env.PORT || 3000,
  EVERY = (+process.env.REFRESH_MIN || 15) * 60000;
const file = (k) => path.join(__dirname, "data", MGP.FILE(k) + ".json");

async function save(k) {
  try {
    const j = await MGP.fetchLive(k),
      f = file(k);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(j));
    console.log("✓", k);
  } catch (e) {
    console.log("✗", k, e.message);
  }
}
let busy = false;
async function update() {
  if (busy) return;
  busy = true;
  console.log("Aggiornamento dati…");
  MGP.reset();
  for (const k of MGP.CORE) {
    // le foto cambiano di rado: una volta al giorno
    if (
      k === "photos" &&
      fs.existsSync(file(k)) &&
      Date.now() - fs.statSync(file(k)).mtimeMs < 864e5
    )
      continue;
    await save(k);
  }
  try {
    const rd = (k) => JSON.parse(fs.readFileSync(file(k), "utf8")).Races;
    // gare con risultati della gara e/o della sprint (una gara con la sola sprint conta comunque)
    const rounds = [
      ...new Set([...rd("results"), ...rd("sprint")].map((r) => r.round)),
    ].sort((a, b) => a - b);
    for (const n of rounds)
      for (const p of ["dstand", "cstand"]) await save(p + "_" + n);
    // avviso se una gara già finita non ha ancora i risultati nell'API
    const got = new Set(rd("results").map((r) => r.round));
    for (const r of rd("races"))
      if (
        !got.has(r.round) &&
        new Date(r.date + "T" + (r.time || "23:59:59Z")).getTime() <
          Date.now() - 3 * 36e5
      )
        console.log(
          "⚠ gara " +
            r.round +
            " (" +
            r.raceName +
            ") senza risultati nell'API: i punti non sono completi",
        );
  } catch (e) {
    console.log("Errore classifiche:", e.message);
  }
  await logos();
  console.log("Aggiornamento finito");
  busy = false;
}
// Scarica in locale i loghi (MotoGP e squadre) la prima volta: poi si vedono sempre, anche offline
async function logos() {
  const f = path.join(__dirname, "img", "motogp-logo.png");
  if (!fs.existsSync(f)) {
    try {
      const r = await fetch(
        "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a0/Moto_Gp_logo.svg/1280px-Moto_Gp_logo.svg.png",
        {
          headers: { "User-Agent": "Report_MotoGP_2026/1.0 (local dashboard)" },
        },
      );
      if (r.ok && (r.headers.get("content-type") || "").startsWith("image/")) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
        console.log("✓ logo MotoGP");
      } else console.log("✗ logo MotoGP HTTP", r.status);
    } catch (e) {
      console.log("✗ logo MotoGP", e.message);
    }
  }
  try {
    const dir = path.join(__dirname, "img", "teams"),
      EXT = {
        "image/svg+xml": "svg",
        "image/png": "png",
        "image/webp": "webp",
        "image/jpeg": "jpg",
      },
      seen = {},
      names = {};
    fs.mkdirSync(dir, { recursive: true });
    for (const r of JSON.parse(fs.readFileSync(file("results"), "utf8")).Races)
      for (const y of r.Results) {
        seen[y.Constructor.constructorId] ||= y.Constructor.logo;
        names[y.Constructor.constructorId] = y.Constructor.name;
      }
    for (const [id, url] of Object.entries(seen)) {
      if (
        !url ||
        !/^[a-z0-9_]+$/.test(id) ||
        fs.readdirSync(dir).some((n) => n.startsWith(id + "."))
      )
        continue;
      try {
        const r = await fetch(url),
          e = EXT[(r.headers.get("content-type") || "").split(";")[0]];
        if (r.ok && e) {
          fs.writeFileSync(
            path.join(dir, id + "." + e),
            Buffer.from(await r.arrayBuffer()),
          );
          console.log("✓ logo squadra", id);
        }
      } catch {}
    }
    const has = (id) => fs.readdirSync(dir).some((n) => n.startsWith(id + "."));
    // Poi TheSportsDB (badge delle squadre): prova col nome completo e con la sola marca
    for (const id of Object.keys(seen)) {
      if (has(id)) continue;
      const nm = names[id] || id,
        tries = [
          nm,
          nm
            .replace(
              /\b(racing|team|motogp|factory|lenovo|castrol|energy|monster|red bull|bk8|pertamina|enduro|superfile|prima)\b/gi,
              "",
            )
            .replace(/\s+/g, " ")
            .trim(),
        ];
      for (const t of tries) {
        if (!t || has(id)) continue;
        try {
          const j = await (
              await fetch(
                "https://www.thesportsdb.com/api/v1/json/3/searchteams.php?t=" +
                  encodeURIComponent(t),
              )
            ).json(),
            k = (nm
              .toLowerCase()
              .match(
                /ducati|aprilia|gresini|vr46|trackhouse|honda|lcr|yamaha|pramac|ktm|tech3/,
              ) || [])[0],
            x = (j.teams || []).find(
              (y) =>
                /motorsport|motorcycle|racing/i.test(y.strSport || "") &&
                k &&
                (y.strTeam || "")
                  .toLowerCase()
                  .replace(/[^a-z0-9]/g, "")
                  .includes(k) &&
                (y.strBadge || y.strLogo),
            );
          if (!x) continue;
          const r = await fetch(x.strBadge || x.strLogo);
          if (r.ok) {
            fs.writeFileSync(
              path.join(dir, id + ".png"),
              Buffer.from(await r.arrayBuffer()),
            );
            console.log("✓ logo squadra (TheSportsDB)", id, x.strTeam);
          }
        } catch {}
      }
    }
    // Per le squadre rimaste senza logo: cerca il logo su Wikimedia Commons (il titolo del file deve contenere "logo" e il nome)
    const UA = { "User-Agent": "Report_MotoGP_2026/1.0 (local dashboard)" },
      Q = [
        ["pramac", "Pramac Racing logo", /pramac/i],
        ["tech3", "Tech3 Racing logo", /tech ?3/i],
        ["gresini", "Gresini Racing logo", /gresini/i],
        ["vr46", "VR46 Racing Team logo", /vr ?46/i],
        ["trackhouse", "Trackhouse Racing logo", /trackhouse/i],
        ["ducati", "Ducati Corse logo", /ducati/i],
        ["aprilia", "Aprilia Racing logo", /aprilia/i],
        ["ktm", "Red Bull KTM Factory Racing logo", /ktm/i],
        ["lcr", "LCR Honda logo", /lcr/i],
        ["honda", "Honda Racing Corporation logo", /honda|hrc/i],
        ["yamaha", "Yamaha Motor Racing logo", /yamaha/i],
      ];
    for (const id of Object.keys(seen)) {
      if (fs.readdirSync(dir).some((n) => n.startsWith(id + "."))) continue;
      const q = Q.find((x) => id.includes(x[0]));
      if (!q) continue;
      try {
        const j = await (
            await fetch(
              "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=10&prop=imageinfo&iiprop=url%7Cmime&iiurlwidth=512&gsrsearch=" +
                encodeURIComponent(q[1]),
              { headers: UA },
            )
          ).json(),
          hit = Object.values(j.query?.pages || {})
            .sort((a, b) => a.index - b.index)
            .find(
              (p) =>
                /logo/i.test(p.title) &&
                q[2].test(p.title) &&
                /^image\/(svg|png)/.test(p.imageinfo?.[0]?.mime || ""),
            );
        if (!hit) continue;
        const ii = hit.imageinfo[0],
          u = ii.mime.includes("svg") ? ii.thumburl || ii.url : ii.url,
          r = await fetch(u, { headers: UA }),
          e = (r.headers.get("content-type") || "").includes("svg")
            ? "svg"
            : "png";
        if (r.ok) {
          fs.writeFileSync(
            path.join(dir, id + "." + e),
            Buffer.from(await r.arrayBuffer()),
          );
          console.log("✓ logo squadra (Commons)", id, hit.title);
        }
      } catch {}
    }
    const miss = Object.keys(seen).filter((id) => !has(id));
    if (miss.length)
      console.log(
        "Squadre senza logo (metti img/teams/<id>.svg o .png):",
        miss.join(", "),
      );
  } catch (e) {
    console.log("Errore loghi squadre:", e.message);
  }
}
const T = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".txt": "text/plain",
};
http
  .createServer((q, s) => {
    const u = decodeURIComponent(new URL(q.url, "http://x").pathname);
    if (u === "/api/refresh") {
      update();
      return s.end("ok");
    }
    const f = path.join(__dirname, u === "/" ? "index.html" : u);
    if (
      !f.startsWith(__dirname) ||
      !T[path.extname(f)] ||
      !fs.existsSync(f) ||
      fs.statSync(f).isDirectory()
    ) {
      s.statusCode = 404;
      return s.end("404");
    }
    s.setHeader("Content-Type", T[path.extname(f)] + ";charset=utf-8");
    s.setHeader("Cache-Control", "no-store");
    fs.createReadStream(f).pipe(s);
  })
  .listen(PORT, () => {
    console.log("Apri http://localhost:" + PORT);
    update();
    setInterval(update, EVERY);
  });
