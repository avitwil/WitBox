// Stub of the native bridge for screenshots of the Setup window in a plain browser (tests/setup-screens.sh).
// location.hash = "#<lang>,<scene>"; scenes below. Not part of the app.
(function () {
  var parts = location.hash.replace("#", "").split(","), L = parts[0] || "en", scene = parts[1] || "what";
  window.ipc = { postMessage: function (m) { var q = JSON.parse(m); setTimeout(function () { window.cbNative.resolve(q.id, q.cmd === "_setupPreflight" ? D.preflight : {ok: true}); }, 0); } };
  var st = function (id, he, en, state, message) { return {id: id, title: {he: he, en: en}, state: state, message: message || ""}; };
  var steps = function (states, msg) { var d = [["packages", "חבילות מערכת", "System packages"], ["files", "קובצי WitBox", "WitBox files"], ["node", "סביבת ההרצה ומודולי השרת", "Runtime and server modules"],
    ["claude", "חשבון Claude", "Claude account"], ["voice", "קול עברי", "Hebrew voice"], ["pc", "המחשב של הבוטים", "The bots' computer"], ["service", "שירות ורשת", "Service and network"], ["app", "האפליקציה", "The app"]];
    return d.map(function (x, i) { return st(x[0], x[1], x[2], states[i] || "waiting", states[i] === "running" || states[i] === "failed" ? msg : ""); }); };
  var log = ["fake installer: what=all dir=/opt/witbox lang=" + L + " net=builtin pc=containers voice=1", "[packages] apt-get install", "root steps through: /usr/bin/pkexec", "  Setting up curl ...", "  Setting up socat ...", "  Setting up qemu-utils ...", "[files] /opt/witbox", "WitBox 1.20.0 unpacked", "[node] Node.js 24"];
  var S0 = {phase: "idle", steps: [], log: [], what: "all"};
  var win = [st("wsl", "‏Windows Subsystem for Linux‏ (WSL2)", "Windows Subsystem for Linux (WSL2)", "running", "restart"), st("distro", "‏Ubuntu‏ בתוך WSL", "Ubuntu inside WSL", "waiting"), st("prepare", "הכנת סביבת הלינוקס", "Preparing the Linux environment", "waiting"), st("fetch", "הורדת WitBox", "Downloading WitBox", "waiting")];
  var scenes = {
    "what": function () {},
    "what-app": function () { choice.what = "app"; },
    "server": function () { view = "server"; },
    "server-nokvm": function () { view = "server"; D.preflight = {kvm: false, podman: true, ramGb: 8, diskGb: 60, recommendPc: "containers", reason: "no-kvm"}; choice.pc = "containers"; },
    "run": function () { S = {phase: "running", what: "all", steps: steps(["done", "done", "running"], "Node.js 24"), log: log}; },
    "run-details": function () { S = {phase: "running", what: "all", steps: steps(["done", "done", "running"], "Node.js 24"), log: log}; $("details").open = true; },
    "need-claude": function () { S = {phase: "need", what: "all", steps: steps(["done", "done", "done", "running"]), log: log, need: {what: "claude-login", url: "https://claude.ai/oauth/authorize?code=true&client_id=fake-0000", code: "WXYZ-1234", qr: D.qrSample}}; },
    "need-tailscale": function () { S = {phase: "need", what: "all", steps: steps(["done", "done", "done", "done", "done", "done", "running"]), log: log, need: {what: "tailscale-login", url: "https://login.tailscale.com/a/1a2b3c4d5e6f", code: "", qr: D.qrSample}}; },
    "failed": function () { S = {phase: "failed", what: "all", error: "npm could not install the server modules (no internet connection?)", steps: steps(["done", "done", "failed"], "npm could not install the server modules (no internet connection?)"),
      log: log.concat(["npm error code ENOTFOUND", "npm error network request to https://registry.npmjs.org/ failed", "[node] npm could not install the server modules (no internet connection?)"])}; },
    "done-server": function () { S = {phase: "done", what: "all", setupUrl: "http://127.0.0.1:8090/setup?t=x", url: "", steps: steps(["done", "done", "done", "done", "skipped", "done", "done", "done"]), log: log}; },
    "done-app": function () { S = {phase: "done", what: "app", steps: [st("app", "התקנת האפליקציה", "Installing the app", "done")], log: []}; },
    "terminal": function () { S = {phase: "terminal", what: "all", steps: [], log: [], command: "bash '/home/dana/Downloads/witbox/install.sh' '--all' '--dir' '/opt/witbox' '--lang' '" + L + "' '--net' 'builtin' '--pc' 'vm' '--voice' '--yes'"}; },
    "restart": function () { D.platform = "windows"; S = {phase: "restart", what: "all", steps: win, log: []}; },
    "legacy": function () { S = {phase: "running", what: "all", legacy: true, steps: [st("install", "התקנה (פלט המתקין מוצג למטה)", "Installing (the installer's output is shown below)", "running")], log: ["", "==> 1/9  System packages", "  ✓ all system programs are installed (apt-get)", "", "==> 2/9  A few questions", "  ✓ bots' shared computer: 8 GB RAM, 4 cores"]}; }
  };
  S = S0; lang = L; choice.voice = L === "he";
  (scenes[scene] || scenes.what)();
  render();
})();
