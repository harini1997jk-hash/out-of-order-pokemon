/*
 * Pokémon Explorer — BROKEN VERSION
 *
 * This version has NO stale-response protection.
 * Every response is shown the moment it arrives, even if the user
 * has already picked a different Pokémon. That is the bug we want to see.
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
const clearLogButton = document.getElementById("clear-log-button");

// The five cards on the page. Each one has "<key>-section", "<key>-body" and "<key>-owner" in the HTML.
const SECTION_KEYS = ["basic", "species", "type", "evolution", "item"];

// ---------- What the user selected most recently ----------

let selectedPokemonId = null;
let selectedPokemonName = null;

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

function addLog(message, kind) {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  const line = makeElement("li", `${time}  ${message}`, kind);
  requestLog.prepend(line); // newest first
}

// ---------- Fetching ----------

/**
 * Fetch one endpoint and return its JSON.
 * Throws an Error if the network fails or the server answers with an error status.
 * `label` is only used for the request log (it says which selection made the request).
 */
async function fetchJson(path, label) {
  const startTime = performance.now();
  addLog(`[${label}] → GET ${path}`, "start");

  let response;
  try {
    response = await fetch(POKEMON_API + path);
  } catch (networkError) {
    const ms = Math.round(performance.now() - startTime);
    addLog(`[${label}] ✖ ${path} — network error after ${ms} ms`, "error");
    throw new Error(`Network error while loading ${path}. Check your connection.`);
  }

  const ms = Math.round(performance.now() - startTime);

  if (!response.ok) {
    addLog(`[${label}] ✖ ${path} — status ${response.status} after ${ms} ms`, "error");
    throw new Error(`The server answered ${response.status} for ${path}.`);
  }

  addLog(`[${label}] ← ${path} — status ${response.status} in ${ms} ms`, "done");
  return response.json();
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
 * This does NOT fix anything — it only makes wrong information easy to spot.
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
 */
async function loadSpeciesAndEvolution(pokemon, label) {
  const ownerName = pokemon.name;
  let currentStep = "species"; // which card we are working on (used if something fails)

  try {
    // Request 2 — needs species.name from request 1
    const species = await fetchJson(`/pokemon-species/${pokemon.species.name}`, label);
    renderSpecies(species, ownerName); // BUG: shown even if the user picked another Pokémon

    // Request 4 — needs the chain id, which only exists in the species response
    currentStep = "evolution";
    const chainId = getIdFromUrl(species.evolution_chain.url);
    const evolution = await fetchJson(`/evolution-chain/${chainId}`, label);
    const stages = getEvolutionStages(evolution.chain);
    renderEvolution(stages, ownerName); // BUG: may belong to an old selection

    // Request 5 — needs the item name, which only exists in the evolution chain
    currentStep = "item";
    const stageWithItem = stages.find((stage) => stage.itemName);
    if (!stageWithItem) {
      showSectionMessage("item", ownerName, "No item needed to evolve.");
      return;
    }
    const item = await fetchJson(`/item/${stageWithItem.itemName}`, label);
    renderItem(item, ownerName); // BUG: may belong to an old selection
  } catch (error) {
    // BUG: an old request's error is shown even if the user moved on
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
async function loadTypeInfo(pokemon, label) {
  const ownerName = pokemon.name;
  try {
    const firstType = pokemon.types[0].type.name;
    const typeData = await fetchJson(`/type/${firstType}`, label);
    renderTypeInfo(typeData, ownerName); // BUG: may belong to an old selection
  } catch (error) {
    showSectionError("type", ownerName, error.message);
    showError(`${ownerName}: ${error.message}`);
  }
}

/** Load everything for one selection. */
async function loadPokemon(pokemonId, pokemonName) {
  const label = pokemonName;
  addLog(`[${label}] New selection — starting requests`, "info");

  clearErrors();
  showLoading(`Loading ${pokemonName}…`);
  resetAllSections();

  // Request 1 — no dependency, so it starts straight away.
  let pokemon;
  try {
    pokemon = await fetchJson(`/pokemon/${pokemonId}`, label);
  } catch (error) {
    // BUG: this error appears even if the user has already selected something else.
    hideLoading();
    showSectionError("basic", pokemonName, error.message);
    for (const key of ["species", "type", "evolution", "item"]) {
      showSectionMessage(key, pokemonName, "Skipped — it needs the basic info request.");
    }
    showError(`Could not load ${pokemonName}. ${error.message}`);
    return;
  }

  // BUG: no check here. If the user picked another Pokémon while we waited,
  // this old answer still replaces what is on screen.
  renderBasicInfo(pokemon);

  // Requests 2 and 3 do not depend on each other, so start both now
  // and only then wait for both to finish.
  const speciesBranch = loadSpeciesAndEvolution(pokemon, label);
  const typeBranch = loadTypeInfo(pokemon, label);
  await Promise.all([speciesBranch, typeBranch]);

  // BUG: an old selection finishing hides the spinner while the new one is still loading.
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
});
