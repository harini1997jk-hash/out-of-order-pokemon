# Out of Order — Chain, Race, Recover

A small Pokémon Explorer, built three times with HTML, CSS and plain JavaScript:

| Folder | What it does |
|---|---|
| `broken-version/` | Shows every response the moment it arrives. No stale-response protection. Older answers can overwrite newer ones. |
| `fixed-version/` | Same page, same requests. Each selection gets a **request ID**, and any response that is not from the latest selection is ignored. |
| `enhanced-version/` | Request ID **plus** an `AbortController`: the previous selection's pending fetches are cancelled, and the request ID still ignores anything stale. The log shows pending / received / displayed / aborted / ignored / failed states. |

All data comes from the assignment API Hub, not the public PokéAPI:
`https://api-hub-50046202742.development.catalystappsail.in/api/pokeapi`

---

## 1. How to run

**Option A: open the file directly.** Double-click `broken-version/index.html` or `fixed-version/index.html`. The hub allows requests from `file://` pages.

**Option B: use a local server (recommended).** From this folder, run:

```bash
python3 -m http.server 5500
```

Then open:

- http://localhost:5500/broken-version/
- http://localhost:5500/fixed-version/
- http://localhost:5500/enhanced-version/

(The VS Code "Live Server" extension also works.)

**Switching versions:** use the **Broken | Fixed | Enhanced** toggle at the top right of either page. It opens the other folder's page, so the selection and request log start fresh. To keep the requests from both versions in the Network panel, tick **Preserve log**.

---

## 2. What the page shows

- **Current selection** (dark box): updated as soon as you pick a Pokémon, before any data arrives.
- **Five cards**, one per request. Each card has a `for: <name>` label that says which Pokémon its data belongs to.
- **Match status**: compares every card's `for:` label with the current selection.
  - ✔ green: everything on screen belongs to the current selection
  - ✖ red: an outdated response is on screen. The wrong card also gets a red border.
- **Loading indicator**, an **error box** with a **Retry** button, and a **Request log** with the time of each request as measured by the page.

The match check only *detects* wrong data. It does not prevent it. It is the same in both versions, so you can compare them fairly.

---

## 3. The requests (Chain + Parallel)

```
1. /pokemon/{id}                    no dependency, starts first
     ├─► 2. /pokemon-species/{name}  WAITS for 1 (needs species.name)
     │        └─► 4. /evolution-chain/{id}   WAITS for 2 (id is in species.evolution_chain.url)
     │                 └─► 5. /item/{name}   WAITS for 4 (only if the evolution needs an item)
     └─► 3. /type/{name}             WAITS for 1, RUNS TOGETHER with 2
```

Images come from `/api/pokeapi/sprite/{id}.png` and `/api/pokeapi/item-sprite/{name}.png`.

In the code (`loadPokemon` in either `script.js`), requests 2 and 3 are started one after the other *without* waiting, and then `Promise.all` waits for both:

```js
const speciesBranch = loadSpeciesAndEvolution(pokemon, ...); // starts request 2
const typeBranch    = loadTypeInfo(pokemon, ...);            // starts request 3 immediately
await Promise.all([speciesBranch, typeBranch]);               // now wait for both
```

**Documented delays** (from the hub's API docs, *not* measured): level 1 = 2000 ms, level 2 = 1000 ms, level 3 = 500 ms, level 4 = 300 ms.
Your own Network panel times will be higher because of network latency. Record what you actually see.

### Planning table 1: the three requests

| This request… | Can it run at the same time as others? | Must it wait for another request first? | What if its response comes back too late? |
|---|---|---|---|
| 1. `/pokemon/{id}` (basic info) | It runs at the same time as requests from *other* selections. Nothing else for this selection can start before it. | No. It only needs the id from the dropdown. | Broken: it replaces the newer Pokémon's card. Fixed: ignored, and its follow-up requests are never started. |
| 2. `/pokemon-species/{name}` → `/evolution-chain/{id}` → `/item/{name}` | Request 2 runs together with request 3. | Yes. 2 needs `species.name` from 1, 4 needs the chain id from 2, and 5 needs the item name from 4. | Broken: the old species, evolution or item card replaces the new one. Fixed: ignored. |
| 3. `/type/{name}` (type matchups) | Yes, together with request 2. | Yes, it needs `types[0].type.name` from request 1, but it does not need request 2. | Broken: the old type matchups replace the new ones. Fixed: ignored. |

---

## 4. Network panel setup

1. Open DevTools (F12 or ⌥⌘I), then the **Network** tab.
2. Tick **Disable cache**.
3. In the filter box, type `pokeapi` to hide everything else.
4. Look at the **Waterfall** column. Bars that start at the same time ran together. A bar that starts only when another one ends had to wait for it.
5. Click a request, then **Timing**, to read its exact duration.
6. Optional: right-click a column header and add **Response Headers → x-delay-ms**. The hub reports the delay it added.

---

## 5. Find a slow item and a fast item

The hub's delay is fixed per **level**, so the difference between Pokémon comes from how **deep** each one's chain goes:

- Some evolution lines need an **item** (e.g. Pikachu → Raichu needs a Thunder Stone, Eevee → Vaporeon needs a Water Stone). For these, the page makes one more request (`/item/{name}`), so the chain is four requests deep.
- Others evolve by level or trade (e.g. Charmander, Bulbasaur, Squirtle, Gengar). They need no item request, so the chain stops at three requests.

Those are **predictions from the docs**. Confirm them by measuring each candidate in the Network panel (time from the first request starting to the last one finishing), and fill in the table:

### Planning table 2: measured slow and fast items

| Pokémon | Requests made | Measured total time (first start → last finish) | Slow or fast? |
|---|---|---|---|
| Pikachu | | | |
| Eevee | | | |
| Charmander | | | |
| Bulbasaur | | | |
| _(your choice)_ | | | |

Run each Pokémon a few times. Network latency changes from run to run.

---

## 6. Demo script

Use the same steps in both versions and compare.

### A. Wait (chain)
1. Select **Pikachu** and watch the Waterfall.
2. `/pokemon/25` starts alone. `/pokemon-species/...` and `/type/...` start only after it ends.
3. `/evolution-chain/...` starts only after the species request ends, and `/item/...` only after the evolution chain ends.

### B. Run together (parallel)
1. In the same Waterfall, `/pokemon-species/pikachu` and `/type/electric` start at about the same time and overlap.

### C. Race (the bug)
1. Write your prediction **before** you try it.
2. Open **broken-version**. Select the **slow** item, then **immediately** select the **fast** item.
   - Tip: click the dropdown once so it has focus, close it, then press ↓ or ↑ to switch instantly. Each key press is a new selection.
3. Watch the match status, the red-bordered cards, and the Network panel. Can an older request finish later and replace the newer selection?
4. Keep evidence: a screenshot of the page with the Network panel, the request log, and a HAR export (Network panel → ⤓ "Export HAR").
5. Repeat in **fixed-version**. In the request log you should see `⚠ Ignored ...` lines for the old request ID, and the match status should stay green.

Even when the old requests finish **before** the new ones, the broken version still briefly shows the old Pokémon under the new "Current selection". Watch for that as well.

### D. Failure and recovery
- **Not found:** select **MissingNo**. `/pokemon/missingno` answers 404, the error box appears, and the other cards say "Skipped". Pick any other Pokémon and the page works again.
- **Stale error:** select **MissingNo**, then immediately select **Pikachu**.
  - Broken: MissingNo's error appears while Pikachu is the selection, and its spinner logic is mixed up too.
  - Fixed: the log shows `Ignored error` and Pikachu loads cleanly.
- **Network failure:** select a Pokémon, then switch the Network panel's throttling menu to **Offline** while it is loading. You get "Network error…". Switch back to **No throttling** and press **Retry**.
- **One request fails, the rest survive:** in the Network panel, right-click a `/type/...` request → **Block request URL**, then select that Pokémon again. The Type card shows an error, but the other branch still loads. Unblock it and press **Retry**.

---

## 7. Test records (fill in from your own observations)

| # | What I did | Prediction | Result (what I saw) | Explanation |
|---|---|---|---|---|
| 1 | Broken: slow → fast quickly | | | |
| 2 | Fixed: slow → fast quickly | | | |
| 3 | MissingNo → Pikachu quickly (both versions), or Offline + Retry | | | |

---

## 8. The code that prevents stale data (`fixed-version/script.js`)

**Part 1: a counter for the latest selection** (line 51)

```js
let latestRequestId = 0;
```

**Part 2: each selection takes a new number** (line 401, in `loadPokemon`)

```js
latestRequestId = latestRequestId + 1;
const requestId = latestRequestId;   // this selection's own number, kept by its requests
```

**Part 3: the check every response must pass** (line 57)

```js
function isOutdated(requestId, label, whatArrived) {
  if (requestId !== latestRequestId) {
    // ...log "Ignored"...
    return true;
  }
  return false;
}
```

**Part 4: use the check after every `await`, before touching the page** (lines 344, 351, 363, 388, 429)

```js
const species = await fetchJson(`/pokemon-species/${pokemon.species.name}`, label);
if (isOutdated(requestId, label, "species response")) return;  // old? stop here
renderSpecies(species, ownerName);
```

The same check also protects the **error** paths (lines 367, 391, 416) and the **loading indicator** (line 439). An old request can no longer show its error or hide the spinner of the new selection.

**How it works:** when you pick Pikachu, its requests carry `requestId = 1`. When you then pick Charmander, `latestRequestId` becomes 2. Pikachu's requests are still running, because we do not cancel them, and they still finish. But when each one arrives, it compares its own `1` with the latest `2`, sees it is outdated, and returns without changing anything. Only the requests carrying `2` are allowed to update the page. That is why everything on screen belongs to the most recent selection.

In the broken version, the same places have `// BUG:` comments and no check.

---

## 9. Questions to be able to answer

- **Why does one request wait while others can run together?** A request waits only when its URL needs a value that exists only in an earlier response (species name → chain id → item name). Species and type both need only request 1, so they run together.
- **How does the page know an answer is stale?** Its request ID is not equal to `latestRequestId`.
- **What stops information from different selections being mixed?** Every update to the page (render, error, loading) is behind the `isOutdated` check.
- **What happens when a request fails?** `fetchJson` throws. The matching card shows the error, cards that depended on it say "Skipped", the error box offers Retry, and the dropdown keeps working. In the fixed version, an old selection's failure is ignored.
