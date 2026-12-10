using System.Text;

namespace ADArCWebApp.Shared.WiringGuide;

/// <summary>
/// Builds a novice-friendly, component-grouped sequence of wiring steps
/// from the live ADArC workbench state (supports both Breadboard ON and OFF).
/// </summary>
public static class WiringGuideBuilder
{
    public static List<WiringStep> BuildSteps(
        IReadOnlyDictionary<int, ComponentInstance> comps,
        IReadOnlyList<InstanceConnection> connections,
        IReadOnlyList<WireRouteResult> worldRoutes,
        bool showBreadboard,
        int breadboardRowCount,
        Func<string, WirePoint> getHoleWorldCoord,
        Func<ComponentInstance, int, WirePoint> getCompPinWorldCoord)
    {
        var steps = new List<WiringStep>();
        var nonArduinos = comps.Values
            .Where(c => !c.IsArduino() && c.localId != 0)
            .OrderBy(c => c.localId)
            .ToList();

        if (nonArduinos.Count == 0)
            return steps;

        if (showBreadboard)
        {
            BuildBreadboardSteps(steps, comps, connections, worldRoutes, nonArduinos, breadboardRowCount, getHoleWorldCoord, getCompPinWorldCoord);
        }
        else
        {
            BuildDirectSteps(steps, connections, worldRoutes, nonArduinos);
        }

        if (steps.Count > 0)
        {
            int wireCount = steps.Count(s => s.Kind == WiringStepKind.Wire);
            steps.Add(new WiringStep
            {
                Kind = WiringStepKind.Summary,
                PartKey = "Full Circuit",
                PartLabel = "✓ Full Circuit",
                Title = "All Components Wired — Full Circuit View",
                FromLabel = $"{nonArduinos.Count} Component{(nonArduinos.Count == 1 ? "" : "s")}",
                ToLabel = $"{wireCount} Connection{(wireCount == 1 ? "" : "s")}",
                DescriptionHtml = showBreadboard
                    ? "Every component is seated and wired! Here is the complete breadboard circuit with all wires shown together."
                    : "Every component is wired directly to the Arduino! Here is the complete circuit with all wires shown together.",
                WhyText = showBreadboard
                    ? "Notice how the shared +/− power rails and breadboard rows keep the circuit organized. Click Run in the toolbar when ready!"
                    : "Notice how power, ground, and shared bus pins connect directly. Toggle Breadboard ON anytime to see the breadboard version.",
                Color = "#10b981"
            });
        }

        for (int i = 0; i < steps.Count; i++)
        {
            steps[i].Index = i;
        }

        return steps;
    }

    private static void BuildBreadboardSteps(
        List<WiringStep> steps,
        IReadOnlyDictionary<int, ComponentInstance> comps,
        IReadOnlyList<InstanceConnection> connections,
        IReadOnlyList<WireRouteResult> worldRoutes,
        List<ComponentInstance> nonArduinos,
        int breadboardRowCount,
        Func<string, WirePoint> getHoleWorldCoord,
        Func<ComponentInstance, int, WirePoint> getCompPinWorldCoord)
    {
        var usedRoutes = new HashSet<WireRouteResult>();

        // 1. Power & Ground Rails (Arduino -> Breadboard Rail, and Rail Bridges)
        foreach (var route in worldRoutes)
        {
            if (IsRailRoute(route, comps))
            {
                usedRoutes.Add(route);
                bool isBridge = route.Tooltip.Contains("Rail Bridge", StringComparison.OrdinalIgnoreCase);
                bool isPlus = route.Tooltip.Contains("PLUS", StringComparison.OrdinalIgnoreCase)
                           || route.Tooltip.Contains("5V", StringComparison.OrdinalIgnoreCase)
                           || route.Color.Equals("red", StringComparison.OrdinalIgnoreCase);

                string railPrefix = isPlus ? "PLUS" : "MINUS";
                string friendlyTo = isBridge
                    ? (isPlus ? "Opposite + Rail" : "Opposite − Rail")
                    : (isPlus ? "Breadboard + Rail" : "Breadboard − Rail");

                string fromLabel = route.Tooltip.Contains('→')
                    ? route.Tooltip.Split('→')[0].Trim()
                    : (isPlus ? "Left + Rail" : "Left − Rail");

                steps.Add(new WiringStep
                {
                    Kind = WiringStepKind.Wire,
                    PartKey = "Power Rails",
                    PartLabel = "Power Rails",
                    Title = isBridge
                        ? $"Bridge {(isPlus ? "+ (5V)" : "− (GND)")} rails across breadboard"
                        : $"Connect {fromLabel} to {friendlyTo}",
                    FromLabel = fromLabel,
                    ToLabel = friendlyTo,
                    DescriptionHtml = isBridge
                        ? $"Run a jumper wire to link both <strong>{(isPlus ? "red (+)" : "blue (−)")}</strong> power rails together."
                        : $"Plug a <strong>{ColorWord(route.Color)} wire</strong> from <strong>{fromLabel}</strong> to the <strong>{(isPlus ? "red (+)" : "blue (−)")} rail</strong>.",
                    WhyText = isPlus
                        ? "Powers the red (+) rail so multiple components can share 5V cleanly."
                        : "Creates a shared 0V ground bus along the blue (−) rail.",
                    Color = route.Color,
                    RouteTooltip = route.Tooltip,
                    HighlightRailPrefix = ExtractRailPrefix(route.Tooltip) ?? railPrefix,
                    FromWorld = route.Start,
                    ToWorld = route.End
                });
            }
        }

        // 2. Each Component (Mount plug-in step if mounted, followed by its wires)
        foreach (var comp in nonArduinos)
        {
            string partKey = $"comp_{comp.localId}";
            string partLabel = comp.Data.name;

            if (comp.MountedOnBreadboard && comp.BreadboardPinMap.Count > 0)
            {
                var mountTargets = new List<MountTargetPin>();
                var holes = new List<string>();
                foreach (var kv in comp.BreadboardPinMap.OrderBy(k => k.Key))
                {
                    int pinId = kv.Key;
                    if (pinId < 0 || pinId >= comp.Data.pinInfo.Length) continue;
                    string holeId = $"{kv.Value.col}{comp.BreadboardStartRow + kv.Value.rowOffset}";
                    var pin = comp.Data.pinInfo[pinId];
                    holes.Add(holeId);
                    mountTargets.Add(new MountTargetPin(
                        getCompPinWorldCoord(comp, pinId),
                        getHoleWorldCoord(holeId),
                        holeId,
                        $"{ShortPin(pin.name)}→{holeId}"));
                }

                if (mountTargets.Count > 0)
                {
                    string holeSummary = string.Join(", ", holes);
                    steps.Add(new WiringStep
                    {
                        Kind = WiringStepKind.Mount,
                        PartKey = partKey,
                        PartLabel = partLabel,
                        TargetCompId = comp.localId,
                        Title = $"Plug {partLabel} into Breadboard ({holeSummary})",
                        FromLabel = $"{partLabel} Pins",
                        ToLabel = $"BB {holeSummary}",
                        DescriptionHtml = $"Insert <strong>{partLabel}</strong> into breadboard holes <strong>{holeSummary}</strong>.",
                        WhyText = mountTargets.Count > 1 && holes.Select(h => h[0]).Distinct().Count() > 1
                            ? "Spanning across the center gap or separate rows prevents the component's pins from shorting together."
                            : "Placing each pin into its own numbered row keeps signals isolated while giving you adjacent holes in that column to wire into.",
                        Color = "#0284c7",
                        HighlightHoles = holes,
                        MountTargets = mountTargets
                    });
                }
            }

            // Collect routes belonging to this component
            var compRoutes = worldRoutes
                .Where(r => !usedRoutes.Contains(r) && RouteBelongsToComponent(r, comp, breadboardRowCount))
                .OrderBy(r => GetRoutePriority(r.Tooltip, r.Color))
                .ToList();

            foreach (var route in compRoutes)
            {
                usedRoutes.Add(route);
                var (fromLbl, toLbl, holes, railPrefix) = ParseRouteDetails(route);
                steps.Add(new WiringStep
                {
                    Kind = WiringStepKind.Wire,
                    PartKey = partKey,
                    PartLabel = partLabel,
                    TargetCompId = comp.localId,
                    Title = $"Connect {fromLbl} → {toLbl}",
                    FromLabel = fromLbl,
                    ToLabel = toLbl,
                    DescriptionHtml = $"Connect a <strong>{ColorWord(route.Color)} wire</strong> from <strong>{fromLbl}</strong> to <strong>{toLbl}</strong>.",
                    WhyText = BuildWhyText(route.Tooltip, showBreadboard: true, isSharedPin: false),
                    Color = route.Color,
                    RouteTooltip = route.Tooltip,
                    HighlightHoles = holes,
                    HighlightRailPrefix = railPrefix,
                    FromWorld = route.Start,
                    ToWorld = route.End
                });
            }
        }
    }

    private static void BuildDirectSteps(
        List<WiringStep> steps,
        IReadOnlyList<InstanceConnection> connections,
        IReadOnlyList<WireRouteResult> worldRoutes,
        List<ComponentInstance> nonArduinos)
    {
        // Count how many connections share each Arduino pin so we can warn novices nicely
        var arduinoPinCounts = connections
            .GroupBy(c => (c.To.localId, c.ToId))
            .ToDictionary(g => g.Key, g => g.Count());

        foreach (var comp in nonArduinos)
        {
            string partKey = $"comp_{comp.localId}";
            string partLabel = comp.Data.name;

            var compRoutes = worldRoutes
                .Where(r => r.FromId == comp.localId || r.ToId == comp.localId)
                .OrderBy(r => GetRoutePriority(r.Tooltip, r.Color))
                .ToList();

            foreach (var route in compRoutes)
            {
                var matchingConn = connections.FirstOrDefault(c =>
                    c.From.localId == route.FromId && c.To.localId == route.ToId &&
                    $"{c.From.Data.name} {c.From.Data.pinInfo[c.FromId].name} → {c.To.Data.name} {c.To.Data.pinInfo[c.ToId].name}" == route.Tooltip);

                bool isShared = matchingConn != null &&
                    arduinoPinCounts.TryGetValue((matchingConn.To.localId, matchingConn.ToId), out int cnt) &&
                    cnt > 1;

                var (fromLbl, toLbl, _, _) = ParseRouteDetails(route);
                steps.Add(new WiringStep
                {
                    Kind = WiringStepKind.Wire,
                    PartKey = partKey,
                    PartLabel = partLabel,
                    TargetCompId = comp.localId,
                    Title = $"Connect {fromLbl} → {toLbl}",
                    FromLabel = fromLbl,
                    ToLabel = toLbl,
                    DescriptionHtml = $"Plug a <strong>{ColorWord(route.Color)} jumper wire</strong> directly from <strong>{fromLbl}</strong> to <strong>{toLbl}</strong>.",
                    WhyText = BuildWhyText(route.Tooltip, showBreadboard: false, isSharedPin: isShared),
                    Color = route.Color,
                    RouteTooltip = route.Tooltip,
                    FromWorld = route.Start,
                    ToWorld = route.End
                });
            }
        }
    }

    private static bool IsRailRoute(WireRouteResult route, IReadOnlyDictionary<int, ComponentInstance> comps)
    {
        if (route.Tooltip.Contains("Rail Bridge", StringComparison.OrdinalIgnoreCase))
            return true;

        bool fromIsArduino = comps.TryGetValue(route.FromId, out var fromComp) && fromComp.IsArduino();
        if (!fromIsArduino) return false;

        string? hole = ExtractBreadboardHole(route.Tooltip);
        return hole != null && hole.Contains('_', StringComparison.Ordinal);
    }

    private static bool RouteBelongsToComponent(WireRouteResult route, ComponentInstance comp, int breadboardRowCount)
    {
        if (route.FromId == comp.localId || route.ToId == comp.localId)
            return true;

        if (route.Tooltip.StartsWith(comp.Data.name + " ", StringComparison.OrdinalIgnoreCase))
            return true;

        string? hole = ExtractBreadboardHole(route.Tooltip);
        if (hole != null && !hole.Contains('_', StringComparison.Ordinal))
        {
            foreach (var bc in comp.BreadboardConnections)
            {
                if (bc.HoleId.Contains('_', StringComparison.Ordinal)) continue;
                try
                {
                    if (BreadboardNet.AreConnected(hole, bc.HoleId, breadboardRowCount))
                        return true;
                }
                catch
                {
                    // Ignore malformed hole ids
                }
            }
        }

        return false;
    }

    private static string? ExtractBreadboardHole(string tooltip)
    {
        int idx = tooltip.LastIndexOf("Breadboard ", StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return null;
        return tooltip[(idx + "Breadboard ".Length)..].Trim();
    }

    private static string? ExtractRailPrefix(string tooltip)
    {
        string? hole = ExtractBreadboardHole(tooltip);
        if (hole == null || !hole.Contains('_', StringComparison.Ordinal)) return null;
        return hole.Split('_')[0].ToUpperInvariant();
    }

    private static (string From, string To, List<string> Holes, string? RailPrefix) ParseRouteDetails(WireRouteResult route)
    {
        var holes = new List<string>();
        string? railPrefix = null;

        var parts = route.Tooltip.Split('→', 2);
        string from = parts.Length > 0 ? parts[0].Trim() : route.Tooltip;
        string to = parts.Length > 1 ? parts[1].Trim() : "";

        string? hole = ExtractBreadboardHole(route.Tooltip);
        if (hole != null)
        {
            if (hole.Contains('_', StringComparison.Ordinal))
            {
                railPrefix = hole.Split('_')[0].ToUpperInvariant();
                bool isPlus = railPrefix.Contains("PLUS", StringComparison.Ordinal);
                to = isPlus ? "Breadboard + Rail" : "Breadboard − Rail";
            }
            else
            {
                holes.Add(hole);
                to = $"BB {hole}";
            }
        }

        return (from, to, holes, railPrefix);
    }

    private static int GetRoutePriority(string tooltip, string color)
    {
        string t = tooltip.ToUpperInvariant();
        if (t.Contains("5V") || t.Contains("VCC") || t.Contains("VIN") || t.Contains("3V3") || color.Equals("red", StringComparison.OrdinalIgnoreCase))
            return 0;
        if (t.Contains("GND") || t.Contains("CATHODE") || t.Contains("BROWN") || color.Equals("black", StringComparison.OrdinalIgnoreCase))
            return 1;
        return 2;
    }

    private static string BuildWhyText(string tooltip, bool showBreadboard, bool isSharedPin)
    {
        string t = tooltip.ToUpperInvariant();
        var sb = new StringBuilder();

        if (t.Contains("5V") || t.Contains("VCC") || t.Contains("VIN") || t.Contains("3V3") || t.Contains("3.3V"))
            sb.Append("Supplies power (5V / 3.3V) to run this component.");
        else if (t.Contains("GND") || t.Contains("CATHODE") || t.Contains("BROWN"))
            sb.Append("Completes the 0V Ground return path back to the Arduino.");
        else if (t.Contains("SDA"))
            sb.Append("I2C Data line (SDA) — carries sensor/display data; multiple I2C devices can share this bus.");
        else if (t.Contains("SCL"))
            sb.Append("I2C Clock line (SCL) — keeps I2C communication synchronized.");
        else if (t.Contains("ANODE") || t.Contains("LED"))
            sb.Append("Drives the LED on or off from this digital pin.");
        else if (t.Contains("ANALOG") || t.Contains("A0") || t.Contains("A1") || t.Contains("A2") || t.Contains("A3"))
            sb.Append("Reads analog voltage levels (0–1023) into the Arduino.");
        else
            sb.Append("Carries control or sensor signals between this component and the Arduino.");

        if (!showBreadboard && isSharedPin)
            sb.Append(" (Shared Arduino pin — toggle Breadboard ON to see how rails organize shared wires.)");

        return sb.ToString();
    }

    private static string ShortPin(string name) => name.Length > 6 ? name[..6] : name;

    private static string ColorWord(string color) => string.IsNullOrWhiteSpace(color) ? "jumper" : color.ToLowerInvariant();
}
