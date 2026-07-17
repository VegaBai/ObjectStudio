[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Requests,
    [string]$PythonExecutable,
    [string]$SourceInventory = "designs/household-200/inventory.json",
    [string]$Palette = "designs/household-200/style-palette.json",
    [string]$SpecsDirectory = "designs/household-replenishment/specs",
    [string]$InventoryOutput = "designs/household-replenishment/inventory.json",
    [string]$CompileReport = "designs/household-replenishment/compile-report.json",
    [string]$CollectionReport = "designs/household-replenishment/collection-report.json",
    [string]$OutputDirectory = "web/public/models",
    [ValidateRange(1, 32)]
    [int]$Parallelism = 1,
    [string]$BlenderExecutable,
    [Version]$MinimumBlenderVersion = [Version]"5.2.0",
    [switch]$CompileOnly,
    [switch]$SaveBlend,
    [switch]$SkipBlueprint
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepositoryRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$Compiler = Join-Path $RepositoryRoot "pipeline/collection/compile_replenishment.py"
$CollectionGenerator = Join-Path $PSScriptRoot "generate-collection.ps1"

function Resolve-RepositoryPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    if ([System.IO.Path]::IsPathRooted($Path)) {
        return [System.IO.Path]::GetFullPath($Path)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $RepositoryRoot $Path))
}

function Find-PythonExecutable {
    param([string]$ExplicitPath)

    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (Test-Path -LiteralPath $ExplicitPath -PathType Leaf) {
            return [System.IO.Path]::GetFullPath($ExplicitPath)
        }
        $explicitCommand = Get-Command $ExplicitPath -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $explicitCommand) {
            return $explicitCommand.Source
        }
        throw "Python executable does not exist: $ExplicitPath"
    }

    $pathCommand = Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $pathCommand) {
        return $pathCommand.Source
    }

    if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
        $codexPython = Join-Path $env:USERPROFILE ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe"
        if (Test-Path -LiteralPath $codexPython -PathType Leaf) {
            return [System.IO.Path]::GetFullPath($codexPython)
        }
    }

    throw "Python was not found. Pass -PythonExecutable or run this command from Codex, which provides a bundled Python runtime."
}

$ResolvedRequests = Resolve-RepositoryPath $Requests
if (-not (Test-Path -LiteralPath $ResolvedRequests -PathType Leaf)) {
    throw "Shortage request does not exist: $ResolvedRequests"
}

$ResolvedPython = Find-PythonExecutable $PythonExecutable

& $ResolvedPython $Compiler `
    --requests $ResolvedRequests `
    --source-inventory (Resolve-RepositoryPath $SourceInventory) `
    --palette (Resolve-RepositoryPath $Palette) `
    --output-directory (Resolve-RepositoryPath $SpecsDirectory) `
    --inventory-output (Resolve-RepositoryPath $InventoryOutput) `
    --report (Resolve-RepositoryPath $CompileReport)
if ($LASTEXITCODE -ne 0) {
    throw "Furniture replenishment specification compilation failed with exit code $LASTEXITCODE."
}

if ($CompileOnly) {
    Write-Host "CompileOnly selected; Blender generation was skipped."
    return
}

$arguments = @{
    Inventory = $InventoryOutput
    OutputDirectory = $OutputDirectory
    Report = $CollectionReport
    Parallelism = $Parallelism
    MinimumBlenderVersion = $MinimumBlenderVersion
    SaveBlend = [bool]$SaveBlend
    SkipBlueprint = [bool]$SkipBlueprint
}
if (-not [string]::IsNullOrWhiteSpace($BlenderExecutable)) {
    $arguments.BlenderExecutable = $BlenderExecutable
}

& $CollectionGenerator @arguments
if ($LASTEXITCODE -ne 0) {
    throw "Blender 5.2 furniture replenishment failed with exit code $LASTEXITCODE."
}

Write-Host "Furniture replenishment completed; generated models were merged into web/public/models/catalog.json."
