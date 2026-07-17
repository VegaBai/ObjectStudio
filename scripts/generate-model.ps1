[CmdletBinding()]
param(
    [string]$Spec = "designs/pocket-lamp/model_spec.json",
    [string]$OutputDirectory = "web/public/models",
    [string]$BlenderExecutable,
    [Version]$MinimumBlenderVersion = [Version]"5.2.0",
    [string]$BlenderUserResources = "work/blender-user-resources",
    [switch]$SaveBlend,
    [switch]$SkipBlueprint
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepositoryRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))

function Resolve-RepositoryPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    if ([System.IO.Path]::IsPathRooted($Path)) {
        return [System.IO.Path]::GetFullPath($Path)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $RepositoryRoot $Path))
}

function Get-BlenderVersionInfo {
    param([Parameter(Mandatory = $true)][string]$Executable)

    $output = @(& $Executable --version 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw "Unable to query Blender version at $Executable."
    }
    $versionLine = $output | Where-Object { [string]$_ -match '^Blender\s+\d+\.\d+\.\d+' } | Select-Object -First 1
    if (-not $versionLine) {
        throw "Unable to parse Blender version at $Executable."
    }
    $match = [regex]::Match([string]$versionLine, '^Blender\s+(\d+\.\d+\.\d+)')
    if (-not $match.Success) {
        throw "Unable to parse Blender version line: $versionLine"
    }
    return [PSCustomObject]@{
        Path = [System.IO.Path]::GetFullPath($Executable)
        Version = [Version]$match.Groups[1].Value
        Output = @($output | ForEach-Object { [string]$_ })
    }
}

function Find-BlenderExecutable {
    param(
        [string]$ExplicitPath,
        [Parameter(Mandatory = $true)][Version]$MinimumVersion
    )

    $overridePath = $null
    $overrideSource = $null
    if ($ExplicitPath) {
        $overridePath = Resolve-RepositoryPath $ExplicitPath
        $overrideSource = "-BlenderExecutable"
    }
    elseif ($env:BLENDER_EXECUTABLE) {
        $overridePath = Resolve-RepositoryPath $env:BLENDER_EXECUTABLE
        $overrideSource = "BLENDER_EXECUTABLE"
    }
    if ($overridePath) {
        if (-not (Test-Path -LiteralPath $overridePath -PathType Leaf)) {
            throw "$overrideSource points to a missing Blender executable: $overridePath"
        }
        $overrideInfo = Get-BlenderVersionInfo $overridePath
        if ($overrideInfo.Version -lt $MinimumVersion) {
            throw "$overrideSource selected Blender $($overrideInfo.Version), but this pipeline requires Blender $MinimumVersion or newer."
        }
        return $overrideInfo
    }

    $candidates = New-Object System.Collections.Generic.List[string]
    $command = Get-Command blender -ErrorAction SilentlyContinue
    if ($command) {
        $candidates.Add($command.Source)
    }

    if ($env:ProgramFiles) {
        $foundationRoot = Join-Path $env:ProgramFiles "Blender Foundation"
        if (Test-Path -LiteralPath $foundationRoot -PathType Container) {
            Get-ChildItem -LiteralPath $foundationRoot -Filter "blender.exe" -File -Recurse -ErrorAction SilentlyContinue |
                Sort-Object FullName -Descending |
                ForEach-Object { $candidates.Add($_.FullName) }
        }
    }

    $portableRoot = Join-Path $RepositoryRoot "work\blender"
    if (Test-Path -LiteralPath $portableRoot -PathType Container) {
        Get-ChildItem -LiteralPath $portableRoot -Filter "blender.exe" -File -Recurse -ErrorAction SilentlyContinue |
            Sort-Object FullName -Descending |
            ForEach-Object { $candidates.Add($_.FullName) }
    }

    $seen = @{}
    $discovered = @()
    foreach ($candidate in $candidates) {
        if (-not $candidate -or -not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            continue
        }
        $resolved = [System.IO.Path]::GetFullPath($candidate)
        $key = $resolved.ToLowerInvariant()
        if ($seen.ContainsKey($key)) {
            continue
        }
        $seen[$key] = $true
        try {
            $discovered += Get-BlenderVersionInfo $resolved
        }
        catch {
            Write-Warning $_.Exception.Message
        }
    }

    $selected = $discovered |
        Where-Object { $_.Version -ge $MinimumVersion } |
        Sort-Object Version -Descending |
        Select-Object -First 1
    if ($selected) {
        return $selected
    }

    $found = if ($discovered.Count) {
        ($discovered | ForEach-Object { "$($_.Version) at $($_.Path)" }) -join "; "
    }
    else {
        "none"
    }
    throw "Blender $MinimumVersion or newer was not found (found: $found). Install Blender 5.2 LTS, set BLENDER_EXECUTABLE, or pass -BlenderExecutable."
}

function Invoke-BlenderPython {
    param(
        [Parameter(Mandatory = $true)][string]$PythonScript,
        [Parameter(Mandatory = $true)][string[]]$ScriptArguments
    )
    $blenderArguments = @(
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code", "1",
        "--python", $PythonScript,
        "--"
    ) + $ScriptArguments
    & $script:ResolvedBlender @blenderArguments
    if ($LASTEXITCODE -ne 0) {
        throw "Blender script failed with exit code $LASTEXITCODE`: $PythonScript"
    }
}

$ResolvedSpec = Resolve-RepositoryPath $Spec
if (-not (Test-Path -LiteralPath $ResolvedSpec -PathType Leaf)) {
    throw "Model spec does not exist: $ResolvedSpec"
}
$ResolvedOutputDirectory = Resolve-RepositoryPath $OutputDirectory
[System.IO.Directory]::CreateDirectory($ResolvedOutputDirectory) | Out-Null
$ResolvedBlenderUserResources = Resolve-RepositoryPath $BlenderUserResources
[System.IO.Directory]::CreateDirectory($ResolvedBlenderUserResources) | Out-Null
$env:BLENDER_USER_RESOURCES = $ResolvedBlenderUserResources
$BlenderInfo = Find-BlenderExecutable -ExplicitPath $BlenderExecutable -MinimumVersion $MinimumBlenderVersion
$ResolvedBlender = $BlenderInfo.Path

$specData = Get-Content -LiteralPath $ResolvedSpec -Raw -Encoding UTF8 | ConvertFrom-Json
$modelId = [string]$specData.id
if (-not $modelId -or $modelId -notmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$') {
    throw "Spec id must be a lowercase kebab-case identifier. Got: $modelId"
}

$BlueprintScript = Join-Path $RepositoryRoot "pipeline\blender\blueprint.py"
$BuildScript = Join-Path $RepositoryRoot "pipeline\blender\build_model.py"
$ValidateScript = Join-Path $RepositoryRoot "pipeline\blender\validate_glb.py"
$specDirectory = Split-Path $ResolvedSpec -Parent
$specFileName = [System.IO.Path]::GetFileName($ResolvedSpec)
$blueprintFileName = if ($specFileName -ieq "model_spec.json") { "blueprint.svg" } else { "$modelId-blueprint.svg" }
$BlueprintPath = Join-Path $specDirectory $blueprintFileName
$PublicBlueprintPath = Join-Path $ResolvedOutputDirectory "$modelId-blueprint.svg"
$GlbPath = Join-Path $ResolvedOutputDirectory "$modelId.glb"
$ManifestPath = Join-Path $ResolvedOutputDirectory "$modelId.manifest.json"
$ValidationPath = Join-Path $ResolvedOutputDirectory "$modelId.validation.json"
$BlendPath = Join-Path $specDirectory "$modelId.blend"
$CatalogPath = Join-Path $ResolvedOutputDirectory "catalog.json"

Write-Host "Blender: $ResolvedBlender"
$BlenderInfo.Output | ForEach-Object { Write-Host $_ }
Write-Host "Blender user resources: $ResolvedBlenderUserResources"

if (-not $SkipBlueprint) {
    Invoke-BlenderPython -PythonScript $BlueprintScript -ScriptArguments @(
        "--spec", $ResolvedSpec,
        "--output", $BlueprintPath
    )
    Copy-Item -LiteralPath $BlueprintPath -Destination $PublicBlueprintPath -Force
}
elseif (-not (Test-Path -LiteralPath $PublicBlueprintPath -PathType Leaf)) {
    Write-Warning "Blueprint generation was skipped and no public blueprint exists at $PublicBlueprintPath"
}

$buildArguments = @(
    "--spec", $ResolvedSpec,
    "--output", $GlbPath,
    "--manifest", $ManifestPath
)
if ($SaveBlend) {
    $buildArguments += @("--blend-output", $BlendPath)
}
Invoke-BlenderPython -PythonScript $BuildScript -ScriptArguments $buildArguments

Invoke-BlenderPython -PythonScript $ValidateScript -ScriptArguments @(
    "--input", $GlbPath,
    "--spec", $ResolvedSpec,
    "--report", $ValidationPath
)

$existingModels = @()
if (Test-Path -LiteralPath $CatalogPath -PathType Leaf) {
    $existingCatalog = Get-Content -LiteralPath $CatalogPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($existingCatalog -is [System.Array]) {
        $existingModels = @($existingCatalog)
    }
    elseif ($existingCatalog.PSObject.Properties.Name -contains "models") {
        $existingModels = @($existingCatalog.models)
    }
    elseif ($existingCatalog.PSObject.Properties.Name -contains "assets") {
        $existingModels = @($existingCatalog.assets)
    }
}

$version = if ($specData.metadata.version) { [string]$specData.metadata.version } else { "1.0.0" }
$record = [ordered]@{
    id = $modelId
    name = [string]$specData.name
    description = [string]$specData.description
    version = $version
    revision = $version
    url = "/models/$modelId.glb"
    manifestUrl = "/models/$modelId.manifest.json"
    validationUrl = "/models/$modelId.validation.json"
    blueprintUrl = "/models/$modelId-blueprint.svg"
    dimensions = $specData.dimensions
    metadata = $specData.metadata
}

$updatedModels = @($existingModels | Where-Object { [string]$_.id -ne $modelId }) + @($record)
$catalog = [ordered]@{
    schemaVersion = 1
    generatedAt = [DateTime]::UtcNow.ToString("o")
    models = @($updatedModels | Sort-Object { [string]$_.id })
}
$catalogJson = $catalog | ConvertTo-Json -Depth 20
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($CatalogPath, $catalogJson + [Environment]::NewLine, $utf8NoBom)

Write-Host "Model pipeline completed."
Write-Host "  GLB:        $GlbPath"
Write-Host "  Manifest:   $ManifestPath"
Write-Host "  Validation: $ValidationPath"
Write-Host "  Blueprint:  $PublicBlueprintPath"
Write-Host "  Catalog:    $CatalogPath"
if ($SaveBlend) {
    Write-Host "  Blend:      $BlendPath"
}
