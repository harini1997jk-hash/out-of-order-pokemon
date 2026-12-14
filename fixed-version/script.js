/*
 * Pokémon Explorer — FIXED VERSION
 *
 * Same page, same requests as the broken version.
 * This version has TWO protections. The first is always on, the second is a checkbox:
 *
 *   1. REQUEST ID / "counter method"  (always on)
 *      Every selection gets a bigger number (1, 2, 3, ...). Before a response is allowed to
 *      change the page we check "is my number still the latest number?". If not, it is ignored.
 *
 *   2. AbortController  (only when the "Use AbortController" checkbox is ticked)
 *      Every selection gets its own AbortController. When the user picks something new,
 *      we call .abort() on the previous one, so the browser cancels every request of the
 *      old selection that is still waiting for the server.
 *
 *   Why both together? abort() can only cancel a request that is still in flight. A response
 *   that already arrived (but whose code has not run yet) cannot be cancelled, so the request
 *   ID check still catches it. With the checkbox OFF, the counter method works on its own and
 *   old requests simply keep running until they finish and are ignored.
 *
 * Request plan for one selection:
 *
 *   1. /pokemon/{id}               no dependency (starts first)
 *        |
 *        +--> 2. /pokemon-species/{name}   WAITS for 1 (needs species name)
 *        |        |
 *        |        +--> 4. /evolution-chain/{id}   WAITS for 2 (needs chain id)
 *        |                 |
 *        |                 +--> 5. /item/{name}   WAITS for 4 (only if an item is needed)
 *        |
 *        +--> 3. /type/{name}              WAITS for 1, RUNS TOGETHER with 2
 *
 * Lines marked  ★ COUNTER  belong to the request ID check.
 * Lines marked  ◆ ABORT    belong to AbortController.
 */

// Endpoints from the assignment API Hub (not the original public PokéAPI).
const API_BASE = "https://api-hub-50046202742.development.catalystappsail.in/api/pokeapi";
const POKEMON_API = API_BASE + "/v2";

// ---------- Page elements ----------

const pokemonSelect = document.getElementById("pokemon-select");
const currentSelectionText = document.getElementById("current-selection");
const loadingBox = document.getElementById("loading");
const loadingText = document.getElementById("loading-text");
const matchStatus = document.getElementById("match-status");
const errorBox = document.getElementById("error-box");
const errorList = document.getElementById("error-list");
const retryButton = document.getElementById("retry-button");
const requestLog = document.getElementById("request-log");
const logSummary = document.getElementById("log-summary");
const clearLogButton = document.getElementById("clear-log-button");
const timingBody = document.getElementById("timing-body");
const abortCheckbox = document.getElementById("use-abort"); // the "Use AbortController" checkbox

// The five cards on the page. Each one has "<key>-section", "<key>-body" and "<key>-owner" in the HTML.
const SECTION_KEYS = ["basic", "species", "type", "evolution", "item"];

// ---------- What the user selected most recently ----------

let selectedPokemonId = null;
let selectedPokemonName = null;

// ★ COUNTER, part 1: a number that identifies the most recent selection.
// It goes up by one every time loadPokemon() starts (new selection or Retry).
let latestRequestId = 0;

// ◆ ABORT, part 1: the controller of the most recent selection (only used when the checkbox is ticked).
// Calling .abort() on it cancels every fetch that was given its signal.
let currentController = null;

// Numbers shown above the log (only for the demo, they do not affect any logic).
const stats = { sent: 0, received: 0, aborted: 0, ignored: 0, failed: 0 };

/**
 * ★ COUNTER, part 2: the check every response must pass.
 * Returns true when this response belongs to an older selection and must be ignored.
 */
function isOutdated(requestId, label, whatArrived) {
  if (requestId !== latestRequestId) {
    stats.ignored++;
    addLog(`⚠ [${label}] Stale ${whatArrived} ignored — the latest request is #${latestRequestId}`, "ignored");
    return true;
  }
  return false;
}

/**
 * ◆ ABORT, part 2: is this error just a cancellation we asked for?
 * When a fetch is aborted, the browser rejects it with an error named "AbortError".
 * Real problems (offline, 404, 500) have different errors, so we can tell them apart.
 */
function isAbortError(error) {
  return Boolean(error) && error.name === "AbortError";
}

// ---------- Small helpers ----------

/** Create an element with optional text and CSS class. */
function makeElement(tagName, text, className) {
  const element = document.createElement(tagName);
  if (text !== undefined && text !== null) {
    element.textContent = text;
  }
  if (className) {
    element.className = className;
  }
  return element;
}

/** Turn "thunder-stone" into "thunder stone". */
function prettyName(name) {
  return name.replaceAll("-", " ");
}

/** Get the number at the end of a url like ".../evolution-chain/10/". */
function getIdFromUrl(url) {
  const parts = url.split("/").filter((part) => part !== "");
  return parts[parts.length - 1];
}

/** Pick the English entry out of a list like flavor_text_entries. */
function findEnglish(entries) {
  return entries.find((entry) => entry.language.name === "en");
}

// ---------- Request log ----------

/** Add a line to the log (newest first) and return it, so a pending line can be updated later. */
function addLog(message, kind) {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  const line = makeElement("li", `${time}  ${message}`, kind);
  requestLog.prepend(line);
  updateLogSummary();
  return line;
}

/** Change an existing log line (used to turn "pending" into "received", "aborted" or "failed"). */
function updateLog(line, message, kind) {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  line.textContent = `${time}  ${message}`;
  line.className = kind;
  updateLogSummary();
}

function updateLogSummary() {
  logSummary.textContent =
    `Sent: ${stats.sent} · Received: ${stats.received} · ` +
    `Aborted: ${stats.aborted} · Stale ignored: ${stats.ignored} · Failed: ${stats.failed}`;
}

/** Log that a response passed every check and was drawn on the page. */
function logDisplayed(label, what) {
  addLog(`🟢 [${label}] ${what} displayed`, "displayed");
}

// ---------- Request timing table ----------

// One record per request: when it started, how long it took, and how it ended.
// All numbers come from performance.now() (real time measured by the page) or from the
// server's own "x-delay-ms" response header. Nothing here is invented.
const timings = [];
const selectionStartTime = {}; // label -> time (performance.now()) when that selection began

/** What a request has to wait for before it can start (see the request plan at the top). */
function waitsFor(path) {
  if (path.startsWith("/pokemon-species/")) return "basic info";
  if (path.startsWith("/type/")) return "basic info (parallel)";
  if (path.startsWith("/evolution-chain/")) return "species";
  if (path.startsWith("/item/")) return "evolution chain";
  return "nothing — starts first";
}

function addTiming(label, path, startTime) {
  const timing = {
    label,
    path,
    waits: waitsFor(path),
    startOffset: Math.round(startTime - (selectionStartTime[label] ?? startTime)), // ms after the selection began
    serverDelay: null, // the hub's x-delay-ms header, when it sends one
    ms: null,          // total time of this request (filled in when it ends)
    status: "pending", // pending | received | aborted | failed
  };
  timings.push(timing);
  renderTimings();
  return timing;
}

function finishTiming(timing, status, ms) {
  timing.status = status;
  timing.ms = ms;
  renderTimings();
}

const STATUS_TEXT = { pending: "⏳ pending", received: "✔ received", aborted: "⛔ aborted", failed: "✖ failed" };
const STATUS_CLASS = { pending: "pending", received: "done", aborted: "aborted", failed: "error" };

/** Redraw the table. The bar shows where each request sits on its selection's timeline. */
function renderTimings() {
  // The bar scale for each selection = the end of its slowest request so far (at least 1 second).
  const scale = {};
  for (const t of timings) {
    scale[t.label] = Math.max(scale[t.label] ?? 1000, t.startOffset + (t.ms ?? 0));
  }

  const rows = timings.map((t) => {
    const bar = makeElement("span", null, `timing-bar ${STATUS_CLASS[t.status]}`);
    bar.style.left = `${(t.startOffset / scale[t.label]) * 100}%`;
    bar.style.width = `${Math.max(((t.ms ?? 0) / scale[t.label]) * 100, 1.5)}%`;
    const track = makeElement("span", null, "timing-track");
    track.append(bar);
    const timelineCell = makeElement("td");
    timelineCell.append(track);

    const row = makeElement("tr");
    row.append(
      makeElement("td", t.label),
      makeElement("td", t.path),
      makeElement("td", t.waits),
      makeElement("td", `${t.startOffset} ms`),
      makeElement("td", t.serverDelay === null ? "—" : `${t.serverDelay} ms`),
      makeElement("td", t.ms === null ? "…" : `${t.ms} ms`),
      timelineCell,
      makeElement("td", STATUS_TEXT[t.status], `status-${STATUS_CLASS[t.status]}`)
    );
    return row;
  });
  timingBody.replaceChildren(...rows);
}

// ---------- Fetching ----------

/**
 * Fetch one endpoint and return its JSON.
 *
 * `signal` is the AbortSignal of the current selection. Passing it to fetch() is what
 * lets the browser cancel this request later. ◆ ABORT, part 3
 * When the checkbox is OFF, `signal` is undefined and fetch() behaves as normal (cannot be cancelled).
 *
 * Errors:
 *   - cancelled on purpose  -> the ORIGINAL AbortError is re-thrown, unchanged
 *   - network / server error -> a readable Error is thrown
 * `label` is only used for the request log (it says which request ID made the request).
 */
async function fetchJson(path, label, signal) {
  const startTime = performance.now();
  const elapsed = () => Math.round(performance.now() - startTime); // real measured time
  stats.sent++;
  const logLine = addLog(`⏳ [${label}] GET ${path} — request initiated, pending…`, "pending");
  const timing = addTiming(label, path, startTime);

  // --- Step 1: send the request and wait for the response headers ---
  let response;
  try {
    response = await fetch(POKEMON_API + path, { signal }); // ◆ ABORT: signal goes to fetch
  } catch (error) {
    if (isAbortError(error)) {
      stats.aborted++;
      finishTiming(timing, "aborted", elapsed());
      updateLog(logLine, `⛔ [${label}] GET ${path} — Aborted due to new selection (after ${elapsed()} ms)`, "aborted");
      throw error; // keep the original AbortError so callers can recognise it
    }
    stats.failed++;
    finishTiming(timing, "failed", elapsed());
    updateLog(logLine, `✖ [${label}] GET ${path} — API request failed: network error after ${elapsed()} ms`, "error");
    throw new Error(`Network error while loading ${path}. Check your connection.`, { cause: error });
  }

  // The hub tells us how long it delayed this answer on purpose (a real header, not our guess).
  const delayHeader = response.headers.get("x-delay-ms");
  if (delayHeader !== null) timing.serverDelay = Number(delayHeader);

  if (!response.ok) {
    stats.failed++;
    finishTiming(timing, "failed", elapsed());
    updateLog(logLine, `✖ [${label}] GET ${path} — API request failed: status ${response.status} after ${elapsed()} ms`, "error");
    throw new Error(`The server answered ${response.status} for ${path}.`);
  }

  // --- Step 2: read the body. The same signal can also cancel this step. ---
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (isAbortError(error)) {
      stats.aborted++;
      finishTiming(timing, "aborted", elapsed());
      updateLog(logLine, `⛔ [${label}] GET ${path} — Aborted due to new selection (while reading, after ${elapsed()} ms)`, "aborted");
      throw error;
    }
    stats.failed++;
    finishTiming(timing, "failed", elapsed());
    updateLog(logLine, `✖ [${label}] GET ${path} — API request failed: unreadable response after ${elapsed()} ms`, "error");
    throw new Error(`The response for ${path} could not be read.`, { cause: error });
  }

  stats.received++;
  finishTiming(timing, "received", elapsed());
  updateLog(logLine, `✔ [${label}] GET ${path} — response received (status ${response.status}) in ${elapsed()} ms`, "done");
  return data;
}

// ---------- Loading indicator and errors ----------

function showLoading(message) {
  loadingText.textContent = message;
  loadingBox.classList.remove("hidden");
}

function hideLoading() {
  loadingBox.classList.add("hidden");
}

function showError(message) {
  errorList.append(makeElement("li", message));
  errorBox.classList.remove("hidden");
}

function clearErrors() {
  errorList.replaceChildren();
  errorBox.classList.add("hidden");
}

// ---------- Cards ----------

/** Put new content in a card and remember which Pokémon it belongs to. */
function setSectionContent(key, ownerName, ...elements) {
  document.getElementById(`${key}-body`).replaceChildren(...elements);
  document.getElementById(`${key}-owner`).textContent = ownerName ? `for: ${ownerName}` : "";
  document.getElementById(`${key}-section`).dataset.owner = ownerName || "";
  updateMatchStatus();
}

function showSectionMessage(key, ownerName, message) {
  setSectionContent(key, ownerName, makeElement("p", message, "placeholder"));
}

function showSectionError(key, ownerName, message) {
  setSectionContent(key, ownerName, makeElement("p", message, "section-error"));
}

/** Put every card back to "Loading…" for a new selection. */
function resetAllSections() {
  for (const key of SECTION_KEYS) {
    showSectionMessage(key, null, "Loading…");
  }
}

/**
 * Compare each card's owner with the current selection.
 * Cards that belong to a different Pokémon get a red border.
 * (Same check as the other versions — here it should always stay green.)
 */
function updateMatchStatus() {
  let shownCount = 0;
  let wrongCount = 0;

  for (const key of SECTION_KEYS) {
    const section = document.getElementById(`${key}-section`);
    const owner = section.dataset.owner;
    const isWrong = Boolean(owner) && owner !== selectedPokemonName;

    section.classList.toggle("mismatch", isWrong);
    if (owner) shownCount++;
    if (isWrong) wrongCount++;
  }

  if (shownCount === 0) {
    matchStatus.textContent = "Nothing displayed yet";
    matchStatus.className = "match-status neutral";
  } else if (wrongCount > 0) {
    matchStatus.textContent = `✖ Outdated response displayed — ${wrongCount} card(s) belong to another Pokémon`;
    matchStatus.className = "match-status bad";
  } else {
    matchStatus.textContent = `✔ Everything shown belongs to ${selectedPokemonName}`;
    matchStatus.className = "match-status good";
  }
}

// ---------- Rendering each response ----------

function renderBasicInfo(pokemon) {
  const image = makeElement("img", null, "pokemon-image");
  image.src = `${API_BASE}/sprite/${pokemon.id}.png`;
  image.alt = pokemon.name;

  const details = makeElement("div");
  details.append(makeElement("h3", pokemon.name, "pokemon-name"));

  const facts = makeElement("ul", null, "facts");
  facts.append(makeElement("li", `Pokédex #${pokemon.id}`));

  const typesLine = makeElement("li", "Type: ");
  for (const typeEntry of pokemon.types) {
    typesLine.append(makeElement("span", typeEntry.type.name, "tag"));
  }
  facts.append(typesLine);
  facts.append(makeElement("li", `Height: ${pokemon.height / 10} m · Weight: ${pokemon.weight / 10} kg`));
  details.append(facts);

  const layout = makeElement("div", null, "basic-layout");
  layout.append(image, details);
  setSectionContent("basic", pokemon.name, layout);
}

function renderSpecies(species, ownerName) {
  const genus = findEnglish(species.genera);
  const flavor = findEnglish(species.flavor_text_entries);

  const facts = makeElement("ul", null, "facts");
  facts.append(makeElement("li", genus ? genus.genus : "Unknown category"));
  facts.append(makeElement("li", `Generation: ${prettyName(species.generation.name)}`, "capitalize"));
  facts.append(makeElement("li", `Habitat: ${species.habitat ? prettyName(species.habitat.name) : "unknown"}`, "capitalize"));

  // Flavor text contains line breaks and form-feed characters; replace them with spaces.
  const description = flavor ? flavor.flavor_text.replace(/[\n\f]/g, " ") : "No description.";

  setSectionContent("species", ownerName, facts, makeElement("p", description));
}

function renderTypeInfo(typeData, ownerName) {
  const relations = typeData.damage_relations;

  function tagList(title, list) {
    const line = makeElement("p", `${title}: `);
    if (list.length === 0) {
      line.append("none");
    }
    for (const entry of list) {
      line.append(makeElement("span", entry.name, "tag"));
    }
    return line;
  }

  setSectionContent(
    "type",
    ownerName,
    makeElement("p", `${typeData.name} type`, "capitalize"),
    tagList("Weak to", relations.double_damage_from),
    tagList("Strong against", relations.double_damage_to)
  );
}

/**
 * Walk the evolution chain and return a simple list of stages.
 * (Some Pokémon, like Eevee, branch into many forms. We follow the first branch to keep it simple.)
 */
function getEvolutionStages(chain) {
  const stages = [];
  let node = chain;

  while (node) {
    const details = node.evolution_details[0];
    stages.push({
      name: node.species.name,
      minLevel: details ? details.min_level : null,
      itemName: details && details.item ? details.item.name : null,
      trigger: details ? details.trigger.name : null,
    });
    node = node.evolves_to[0];
  }

  return stages;
}

function renderEvolution(stages, ownerName) {
  const list = makeElement("ul", null, "evolution-stages");

  stages.forEach((stage, index) => {
    if (index > 0) {
      list.append(makeElement("li", "→", "arrow"));
    }
    let text = prettyName(stage.name);
    if (stage.minLevel) text += ` (Lv ${stage.minLevel})`;
    else if (stage.itemName) text += ` (${prettyName(stage.itemName)})`;
    else if (stage.trigger) text += ` (${prettyName(stage.trigger)})`;
    list.append(makeElement("li", text));
  });

  setSectionContent("evolution", ownerName, list);
}

function renderItem(item, ownerName) {
  const image = makeElement("img", null, "item-image");
  image.src = `${API_BASE}/item-sprite/${item.name}.png`;
  image.alt = item.name;

  const effect = findEnglish(item.effect_entries);

  setSectionContent(
    "item",
    ownerName,
    image,
    makeElement("p", prettyName(item.name), "capitalize"),
    makeElement("p", effect ? effect.short_effect : "No description.")
  );
}

// ---------- Loading one selection ----------

/**
 * Branch A: species → evolution chain → evolution item.
 * Each step WAITS because it needs a value from the step before it.
 * After EVERY await we check the request ID before touching the page, and every
 * fetch gets the same `signal`, so one abort() cancels whichever step is pending.
 */
async function loadSpeciesAndEvolution(pokemon, requestId, label, signal) {
  const ownerName = pokemon.name;
  let currentStep = "species"; // which card we are working on (used if something fails)

  try {
    // Request 2 — needs species.name from request 1
    const species = await fetchJson(`/pokemon-species/${pokemon.species.name}`, label, signal); // ◆ ABORT
    if (isOutdated(requestId, label, "species response")) return; // ★ COUNTER
    renderSpecies(species, ownerName);
    logDisplayed(label, "species response");

    // Request 4 — needs the chain id, which only exists in the species response
    currentStep = "evolution";
    const chainId = getIdFromUrl(species.evolution_chain.url);
    const evolution = await fetchJson(`/evolution-chain/${chainId}`, label, signal); // ◆ ABORT
    if (isOutdated(requestId, label, "evolution response")) return; // ★ COUNTER
    const stages = getEvolutionStages(evolution.chain);
    renderEvolution(stages, ownerName);
    logDisplayed(label, "evolution response");

    // Request 5 — needs the item name, which only exists in the evolution chain
    currentStep = "item";
    const stageWithItem = stages.find((stage) => stage.itemName);
    if (!stageWithItem) {
      showSectionMessage("item", ownerName, "No item needed to evolve.");
      return;
    }
    const item = await fetchJson(`/item/${stageWithItem.itemName}`, label, signal); // ◆ ABORT
    if (isOutdated(requestId, label, "item response")) return; // ★ COUNTER
    renderItem(item, ownerName);
    logDisplayed(label, "item response");
  } catch (error) {
    // ◆ ABORT: a cancelled request is not a failure. fetchJson already logged it as
    // "Aborted", so stay silent: no error card, no error box.
    if (isAbortError(error)) return;

    // ★ COUNTER: a REAL error from an old selection must not appear on the new one.
    if (isOutdated(requestId, label, "error")) return;

    showSectionError(currentStep, ownerName, error.message);
    // Later steps of this chain cannot run without the failed one.
    const chainOrder = ["species", "evolution", "item"];
    for (const laterStep of chainOrder.slice(chainOrder.indexOf(currentStep) + 1)) {
      showSectionMessage(laterStep, ownerName, "Skipped — it needs the failed request above.");
    }
    showError(`${ownerName}: ${error.message}`);
  }
}

/**
 * Branch B: type matchups. Needs request 1, but NOT branch A,
 * so it runs at the same time as branch A.
 */
async function loadTypeInfo(pokemon, requestId, label, signal) {
  const ownerName = pokemon.name;
  try {
    const firstType = pokemon.types[0].type.name;
    const typeData = await fetchJson(`/type/${firstType}`, label, signal); // ◆ ABORT
    if (isOutdated(requestId, label, "type response")) return; // ★ COUNTER
    renderTypeInfo(typeData, ownerName);
    logDisplayed(label, "type response");
  } catch (error) {
    if (isAbortError(error)) return; // ◆ ABORT: cancelled on purpose, not an error
    if (isOutdated(requestId, label, "error")) return; // ★ COUNTER
    showSectionError("type", ownerName, error.message);
    showError(`${ownerName}: ${error.message}`);
  }
}

/** Load everything for one selection. */
async function loadPokemon(pokemonId, pokemonName) {
  // ◆ ABORT, part 4: only when the checkbox is ticked.
  // Cancel everything the PREVIOUS selection still has in flight, then create a fresh
  // controller for this selection. The checkbox is read once, when the selection starts.
  const useAbort = abortCheckbox.checked;
  let signal; // stays undefined when the checkbox is OFF, so nothing can be cancelled
  if (useAbort) {
    if (currentController) {
      currentController.abort();
    }
    currentController = new AbortController();
    signal = currentController.signal; // this one signal is passed to every request below
  } else {
    currentController = null; // counter method only: old requests keep running
  }

  // ★ COUNTER, part 3: this selection becomes the latest one.
  // Any request started before this line now has an outdated ID.
  latestRequestId = latestRequestId + 1;
  const requestId = latestRequestId;
  const label = `#${requestId} ${pokemonName}`;
  selectionStartTime[label] = performance.now(); // time zero for this selection's timing rows
  addLog(`[${label}] New selection — Request ID ${requestId}, AbortController ${useAbort ? "ON" : "OFF"}, starting requests`, "info");

  clearErrors();
  showLoading(`Loading ${pokemonName}…`);
  resetAllSections();

  // Request 1 — no dependency, so it starts straight away.
  let pokemon;
  try {
    pokemon = await fetchJson(`/pokemon/${pokemonId}`, label, signal); // ◆ ABORT
  } catch (error) {
    // ◆ ABORT: cancelled because the user picked something else. Say nothing more,
    // and do NOT touch the spinner — it now belongs to the new selection.
    if (isAbortError(error)) return;

    // ★ COUNTER: only the latest selection may show an error or hide the spinner.
    if (isOutdated(requestId, label, "error")) return;

    hideLoading();
    showSectionError("basic", pokemonName, error.message);
    for (const key of ["species", "type", "evolution", "item"]) {
      showSectionMessage(key, pokemonName, "Skipped — it needs the basic info request.");
    }
    showError(`Could not load ${pokemonName}. ${error.message}`);
    return;
  }

  // ★ COUNTER: the user may have picked another Pokémon while we waited. If so, stop here:
  // do not draw this old answer and do not start its follow-up requests.
  if (isOutdated(requestId, label, "basic info response")) return;
  renderBasicInfo(pokemon);
  logDisplayed(label, "basic info response");

  // Requests 2 and 3 do not depend on each other, so start both now
  // and only then wait for both to finish.
  const speciesBranch = loadSpeciesAndEvolution(pokemon, requestId, label, signal);
  const typeBranch = loadTypeInfo(pokemon, requestId, label, signal);
  await Promise.all([speciesBranch, typeBranch]);

  // ★ COUNTER: only the latest selection may hide the loading indicator.
  // (An aborted selection also ends up here, and is stopped by this check.)
  if (isOutdated(requestId, label, "finish signal")) return;
  hideLoading();
  addLog(`[${label}] All requests finished`, "info");
}

// ---------- Events ----------

pokemonSelect.addEventListener("change", () => {
  const option = pokemonSelect.selectedOptions[0];

  // The selection is updated immediately, before any data arrives.
  selectedPokemonId = option.value;
  selectedPokemonName = option.dataset.name;
  currentSelectionText.textContent = option.textContent;

  loadPokemon(selectedPokemonId, selectedPokemonName);
});

retryButton.addEventListener("click", () => {
  if (selectedPokemonId) {
    loadPokemon(selectedPokemonId, selectedPokemonName);
  }
});

clearLogButton.addEventListener("click", () => {
  requestLog.replaceChildren();
  timings.length = 0;
  renderTimings();
  stats.sent = stats.received = stats.aborted = stats.ignored = stats.failed = 0;
  updateLogSummary();
});
