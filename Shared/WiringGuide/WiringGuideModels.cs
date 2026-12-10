namespace ADArCWebApp.Shared.WiringGuide;

public enum WiringStepKind
{
    Wire,
    Mount,
    Summary
}

/// <summary>
/// Represents a single pin-to-hole insertion target during a breadboard component plug-in step.
/// </summary>
public sealed record MountTargetPin(
    WirePoint PinCoordWorld,
    WirePoint HoleCoordWorld,
    string HoleId,
    string Label
);

/// <summary>
/// Represents one novice-friendly step in the step-by-step wiring guide.
/// </summary>
public sealed class WiringStep
{
    public int Index { get; set; }
    public WiringStepKind Kind { get; init; }
    public string PartKey { get; init; } = string.Empty;
    public string PartLabel { get; init; } = string.Empty;
    public string Title { get; init; } = string.Empty;
    public string FromLabel { get; init; } = string.Empty;
    public string ToLabel { get; init; } = string.Empty;
    public string DescriptionHtml { get; init; } = string.Empty;
    public string WhyText { get; init; } = string.Empty;
    public string Color { get; init; } = "#526f8a";
    public int? TargetCompId { get; init; }
    public string? RouteTooltip { get; init; }
    public List<string> HighlightHoles { get; init; } = [];
    public string? HighlightRailPrefix { get; init; }
    public List<MountTargetPin> MountTargets { get; init; } = [];
    public WirePoint? FromWorld { get; init; }
    public WirePoint? ToWorld { get; init; }
}

/// <summary>
/// Groups wiring steps by logical component/stage for the progress roadmap.
/// </summary>
public sealed record WiringPartGroup(
    string PartKey,
    string PartLabel,
    List<int> StepIndices
);
