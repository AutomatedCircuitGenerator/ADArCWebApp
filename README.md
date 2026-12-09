# ADArCWebApp

Navigate to `/ADArCWebApp/` for the webapp.

## Quick Guide: Adding Breadboard Support for a New Component

> [!NOTE]
> **Branching for New Components:** All future branches for adding new components or microcontrollers should be created from `AddDebugTool_PinCoordFinder` rather than `master` (since `master` is automatically synced into `AddDebugTool_PinCoordFinder`). This gives you built-in access to the **Pin Studio** debug tool (press `D`) while authoring `[ComponentPin]` coordinates.
>
> Before opening a PR targeting `master`, strip the Pin Studio debug-tool commits from your branch so the debug tool stays off `master`:
> ```bash
> git rebase --onto origin/master origin/AddDebugTool_PinCoordFinder
> ```

### 1. Ensure Accurate `[ComponentPin]` Coordinates
* Every electrical pin on the component's `.razor` file must have `[ComponentPin(name, label, x, y, number: ...)]` in the component's unscaled SVG coordinate space (matching the `<svg viewBox="...">` / rendered width & height).
* Pin coordinates along the header strip should reflect the physical header spacing (uniform spacing or integer multiples of the pitch for intentional gaps) so `BreadboardMountLayout.Compute` scales the component accurately to the breadboard's `14.4` px row pitch.
* For pins on a breadboard-mounted component that should **not** plug into a breadboard strip hole (e.g., off-board motor/high-current pins), pass `noBreadboard: true` on `[ComponentPin]`.

### 2. Add `@attribute [BreadboardMount(...)]` to the `.razor` File
Defined in `Shared/ComponentData.cs`:

```csharp
[BreadboardMount(
    char col = 'f',                 // Target breadboard column ('a'..'j'); usually 'j' for single-row edge headers
    int extraRotation = 0,          // Extra 90° CW steps (0..3) so the pin strip aligns vertically along the column
    bool allowOppositeStrip = true, // Allow routing to opposite strip/rails when needed
    double maxScale = 2.8,          // Max scale cap (raise or lower to fit the component cleanly on the breadboard)
    double svgWidth = 0,            // Optional explicit SVG width override (0 = auto-measured)
    double svgHeight = 0,           // Optional explicit SVG height override (0 = auto-measured)
    char col2 = '\0'                // Optional 2nd column (e.g. col: 'd', col2: 'g') for trough-straddling dual-row boards
)]
```

* **Standard single-row breakout** (pins along bottom/top edge in SVG):
  `@attribute [BreadboardMount('j')]` (add `extraRotation: 1` / `2` / `3` if the header needs rotation to run vertically along column `'j'`).
* **Dual-row trough-straddling module** (two parallel header rows on opposite edges):
  `@attribute [BreadboardMount('d', col2: 'g', extraRotation: 3, allowOppositeStrip: false)]`.
  Wires automatically avoid breadboard holes underneath the dual-column body (`e` and `f` between `d` and `g`).
* **Off-board components** (without `[BreadboardMount]`):
  Power and ground pins route to the breadboard `+`/`−` power rails, while signal and I2C (`SDA`/`SCL`) pins route directly to the Arduino.

### 3. Verify Power/Ground Pin Naming & Component Attributes
* `ComponentData.GetPinPowerRole(string? pinName)` classifies power (`VCC`, `VIN`, `5V`, `3V3`, `3VO`, etc.) and ground (`GND`, `VSS`, `GROUND`, `COM`, etc.) pins so they route cleanly to the `+`/`−` power rails (with left/right rail bridging so Arduino `5V` and `GND` each connect once to the breadboard rails).
* Add `@attribute [ComponentDocumentation("<page>.html")]` so the component's info link resolves via `DocumentationMap`.
* Use `async Task` (not `async void`) for any async event handlers or interop methods.

### 4. Check & Test
1. Build (`dotnet build`) and drag the component onto the workbench with the breadboard enabled.
2. Verify pin-to-hole alignment at `0°`, CW, CCW, and with the breadboard toggled off.
3. Run a simulation (`▶️ Run`) to confirm generated code and controller behavior match off-board behavior.
