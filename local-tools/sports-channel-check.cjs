// ../../../tmp/chk/c.ts
var import_node_fs = require("node:fs");

// shared/networks.ts
var FULL = {
  "usa net": "USA Network",
  usa: "USA Network",
  "nfl net": "NFL Network",
  nfln: "NFL Network",
  "mlb net": "MLB Network",
  mlbn: "MLB Network",
  "nhl net": "NHL Network",
  nhln: "NHL Network",
  "golf chnl": "Golf Channel",
  golf: "Golf Channel",
  "tennis chnl": "Tennis Channel",
  tele: "Telemundo",
  uni: "Univision",
  univ: "Univision",
  secn: "SEC Network",
  accn: "ACC Network",
  btn: "Big Ten Network",
  cbssn: "CBS Sports Network",
  nbcsn: "NBCSN",
  "prime video": "Prime Video",
  amazon: "Prime Video",
  "the cw": "The CW",
  cw: "The CW"
};
var networkName = (s) => FULL[s.trim().toLowerCase()] ?? s.trim();
var split = (s) => s.toLowerCase().replace(/\b(?:4k|u?hd|sd|720p|1080[ip])\b/g, " ").replace(/\+/g, " plus ").replace(/([a-z])(\d)/g, "$1 $2").replace(/(\d)([a-z])/g, "$1 $2").match(/[a-z]+|\d+/g) ?? [];
var seen = /* @__PURE__ */ new Map();
var parts = (s) => {
  let p = seen.get(s);
  if (!p) {
    const w = split(s);
    if (seen.size > 6e3) seen.clear();
    seen.set(s, p = { words: w, joined: w.join("") });
  }
  return p;
};
var ALSO = { "fs 1": ["fox sports 1"], "fs 2": ["fox sports 2"], "usa network": ["usa"], "big ten network": ["btn"], "cbs sports network": ["cbssn"] };
var SAME = /* @__PURE__ */ new Set(["the", "tv", "network", "us", "usa", "east", "west"]);
var LOCAL = /^(?:abc|cbs|fox|nbc|the cw)$/;
function networkFit(net, channel) {
  const full = parts(networkName(net)).words.join(" ");
  if (full.length < 2) return void 0;
  const { words: ch, joined } = parts(channel.name);
  let best;
  for (const want of [full, ...ALSO[full] ?? []]) {
    const key = want.replace(/ /g, "");
    if (!joined.includes(key)) continue;
    for (let i = 0; i < ch.length; i++) {
      for (let j2 = i + 1; j2 <= ch.length && ch.slice(i, j2).join("").length <= key.length; j2++) {
        if (ch.slice(i, j2).join("") !== key) continue;
        const rest = [...ch.slice(0, i), ...ch.slice(j2)];
        const station = channel.source === "antenna" && LOCAL.test(full);
        if (rest.every((w) => SAME.has(w) || station && /^\d+$/.test(w)) && (best === void 0 || rest.length < best)) best = rest.length;
      }
    }
  }
  return best;
}

// shared/sports.ts
var L = (sport, slug, short, name, group, kind = "match", standings = true) => ({ id: slug, sport, slug, name, short, group, kind, standings });
var LEAGUES = [
  L("football", "nfl", "NFL", "National Football League", "Football"),
  L("basketball", "nba", "NBA", "National Basketball Association", "Basketball"),
  L("baseball", "mlb", "MLB", "Major League Baseball", "Baseball"),
  L("hockey", "nhl", "NHL", "National Hockey League", "Hockey"),
  L("soccer", "eng.1", "Premier League", "English Premier League", "Soccer"),
  L("soccer", "usa.1", "MLS", "Major League Soccer", "Soccer"),
  L("soccer", "esp.1", "La Liga", "Spanish La Liga", "Soccer"),
  L("soccer", "ger.1", "Bundesliga", "German Bundesliga", "Soccer"),
  L("soccer", "ita.1", "Serie A", "Italian Serie A", "Soccer"),
  L("soccer", "fra.1", "Ligue 1", "French Ligue 1", "Soccer"),
  L("soccer", "uefa.champions", "Champions League", "UEFA Champions League", "Soccer"),
  L("soccer", "uefa.europa", "Europa League", "UEFA Europa League", "Soccer"),
  L("soccer", "mex.1", "Liga MX", "Mexican Liga MX", "Soccer"),
  L("rugby", "267979", "Premiership", "Gallagher Premiership Rugby", "Rugby"),
  L("rugby", "180659", "Six Nations", "Six Nations Championship", "Rugby"),
  L("rugby", "164205", "Rugby World Cup", "Rugby World Cup", "Rugby"),
  L("rugby-league", "3", "NRL", "National Rugby League", "Rugby"),
  L("basketball", "wnba", "WNBA", "Women's National Basketball Association", "Basketball"),
  L("football", "college-football", "College Football", "NCAA Football", "College"),
  L("basketball", "mens-college-basketball", "College Hoops", "NCAA Men's Basketball", "College"),
  L("basketball", "womens-college-basketball", "Women's Hoops", "NCAA Women's Basketball", "College"),
  L("racing", "f1", "Formula 1", "Formula 1", "Racing", "field", true),
  L("racing", "nascar-premier", "NASCAR", "NASCAR Cup Series", "Racing", "field", true),
  L("racing", "irl", "IndyCar", "IndyCar Series", "Racing", "field", true),
  L("mma", "ufc", "UFC", "Ultimate Fighting Championship", "Combat", "card", false),
  L("golf", "pga", "PGA Tour", "PGA Tour", "Golf & Tennis", "field", false),
  L("tennis", "atp", "ATP", "ATP Tour", "Golf & Tennis", "card", false),
  L("tennis", "wta", "WTA", "WTA Tour", "Golf & Tennis", "card", false)
];
function channelForBroadcast(broadcast, channels) {
  if (!broadcast) return void 0;
  for (const net of broadcast.split(/,|\/| and |&/).map((x) => x.trim()).filter(Boolean)) {
    let hit;
    let best = Infinity;
    for (const c of channels) {
      const fit = networkFit(net, c);
      if (fit !== void 0 && fit < best) {
        hit = c;
        best = fit;
      }
    }
    if (hit) return hit;
  }
  return void 0;
}

// ../../../tmp/chk/c.ts
var j = JSON.parse((0, import_node_fs.readFileSync)(process.argv[2], "utf8"));
var list = Array.isArray(j) ? j : j.channels ?? Object.values(j).find((v) => Array.isArray(v) && v[0]?.name) ?? [];
console.log("channels", list.length);
for (const n of ["FOX", "NBC", "CBS", "ABC", "The CW", "ESPN", "ESPN2", "ESPNU", "ESPN+", "FS1", "FS2", "TNT", "TBS", "truTV", "USA Net", "NBCSN", "NBA TV", "NFL Net", "NHL Net", "MLB Net", "Golf Chnl", "Tennis Chnl", "BTN", "SECN", "ACCN", "CBSSN", "ION", "Paramount+", "Peacock", "Netflix", "Prime Video", "Apple TV", "HBO Max", "Telemundo", "Univision"])
  console.log(n.padEnd(12), "->", channelForBroadcast(n, list)?.name ?? "-");
