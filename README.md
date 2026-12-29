# StreamWalk

**800 kg/h in. 800 kg/h out. Two units still disagree.** Follow the stream that connects them, check its source line and inspect the one-reading change that would close both balances.

[Open the synthetic recycle](https://4onv.github.io/streamwalk/) · [Download the offline app](https://github.com/4onv/streamwalk/releases/latest/download/index.html) · [Get the example CSV](demo.csv)

![StreamWalk synthetic recycle showing a 5 kg/h residual at V-101, its connections and conditions](preview.png)

StreamWalk turns a CSV into linked equipment sheets. Search by equipment or stream, follow an inlet upstream or an outlet downstream, and carry temperature, absolute pressure, mass flow and vapor fraction into a review. All processing happens locally. No server, simulator or account required.

## Find the discrepancy

1. In the synthetic recycle, **V-101** receives 1,000 kg/h and sends out 995 kg/h. Follow the link to **P-101**. Its residual is −5 kg/h.
2. Search for **S-05** to isolate the two sheets. On CSV line 6, changing 685 to 690 kg/h would close both balances. This is one possible explanation. There may be multiple errors.
3. Use **Open or edit CSV** to try that change and rebuild. The boundary stays balanced. Both unit discrepancies disappear. Or load **Synthetic missing data** to see why an empty field cannot be treated as zero.
4. Export **Linked HTML** for a self-contained, script-free report. Open the report locally and use your browser's print command for a PDF with page breaks between units. Large sheets can span multiple pages.

The interactive release needs only [index.html](https://github.com/4onv/streamwalk/releases/latest/download/index.html). In a checkout, keep `walk.js` next to `index.html`. All three bundled CSVs are invented examples. Downloads include the input data. Treat exported files as private if the streams are proprietary.

## Check independent process trains

Open **Synthetic parallel trains** or run `node walk.js trains.csv --check --tolerance=1`. The four individual units are within ±1 kg/h and overall feed equals discharge. Yet train A has a +2 kg/h discrepancy and train B has −2 kg/h. The group checks flag both and the command exits 1.

Each connected group contains units linked by internal material streams in either direction. Blank endpoints never join groups. Only external streams count toward a group's boundary. A closed recycle without a feed or discharge has an unknown boundary. Group numbers follow first appearance in the CSV. Use equipment tags for comparisons across files. JSON always lists `groups`. Multi-group reports include a linked balance table.

## Input

Transpose your stream table to one row per physical stream. Use this exact header, field order and units. This small example is synthetic.

```csv
stream,from,to,kg_h,temp_c,bar_a,vapor_mol_pct
Feed,,Cooler (E-101),12.5,90,4,100
Product,Cooler (E-101),,12.5,35,3.8,0
```

| Column | Meaning |
| --- | --- |
| `stream` | Unique nonempty stream ID |
| `from`, `to` | Equipment tags. Leave exactly one endpoint blank at the process boundary. No self-loops. |
| `kg_h` | Total mass flow, 0–10⁹ kg/h, up to three decimal places |
| `temp_c` | Temperature in °C, −273.15 to 10⁶ |
| `bar_a` | Absolute pressure in bar, 0–10⁶ |
| `vapor_mol_pct` | Vapor mole percentage, 0–100 |

Blank measurement cells stay unknown. Non-flow readings accept up to six decimal places. Use plain decimal numbers with a leading digit, no thousands separators or exponent. The bounds are parser limits. Include only material streams. Represent a branch with an explicit splitter and a distinct outgoing row for each branch.

Use UTF-8 CSV up to 1 MiB and 1,000 streams. Blank lines after the header are skipped. Quote commas and double embedded quotes. Multiline fields are rejected. Tags are case-sensitive up to 80 UTF-16 code units. Avoid controls and leading or trailing whitespace. Internal spaces and punctuation are preserved. `V 1`, `V-1` and `end` all work. Check spelling because a typo can create another unit. CSV export reproduces the entered text and does not sanitize spreadsheet formulas. Import untrusted tags as text.

## CLI and automation

Use Node.js 22 or 24 with no package dependencies. Run in the checkout or beside the release files.

```sh
node walk.js demo.csv > review.json
node walk.js demo.csv --html > sheets.html
node walk.js partial.csv --check
node walk.js demo.csv --check --tolerance=5
node --test
```

The third command intentionally exits 1. With `--check`, any unknown or out-of-tolerance balance, including overall and group boundaries, exits 1 after printing the report. Invalid input or usage exits 2. Otherwise the exit code is 0. JSON includes the original row numbers, per-unit stream IDs, boundary totals, reasons for unknown balances and candidate changes.

## Interpretation

- Residual = inlet mass flow minus outlet mass flow. Compare its absolute value to the inclusive tolerance in kg/h, default zero. Both flow and tolerance are converted to integer grams per hour for balance comparisons.
- The boundary includes only streams with a blank endpoint. Internal streams cancel in the signed sum of complete unit balances. Recycle flows do not count as new feed. Small individual residuals can also accumulate into a boundary discrepancy.
- No inlet, no outlet or any missing flow makes that balance unknown. A closed loop without external streams has no checkable boundary here. Missing conditions alone do not invalidate mass balance.
- A candidate requires adjacent units with equal and opposite nonzero residuals beyond tolerance. Add the source unit residual to the connecting flow. If the result is in range, that hypothetical change closes both units. Parallel lines can yield multiple alternatives. Evaluate each independently. The app never edits a measurement on your behalf.

Assumes a common steady-state basis with all material streams listed and no accumulation. No component or energy balance, sensor confidence model, phase calculation, fault attribution or operational recommendation. No validation against plant measurements. The inlet and outlet view shows local connectivity. It omits instrumentation, physical routing and piping details.

[Why this project](docs/research-2026-12-27.md) · [MIT license](LICENSE)
