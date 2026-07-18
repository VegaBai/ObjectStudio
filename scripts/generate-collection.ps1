[CmdletBinding()]
param(
    [string]$Inventory = "designs/household-200/inventory.json",
    [string]$OutputDirectory = "web/public/models",
    [string]$Report = "designs/household-200/collection-report.json",
    [string]$LogDirectory = "work/collection-logs",
    [string[]]$Id,
    [string[]]$Room,
    [switch]$Resume,
    [ValidateRange(1, 32)]
    [int]$Parallelism = 1,
    [switch]$AllowMissingSpecs,
    [string]$BlenderExecutable,
    [Version]$MinimumBlenderVersion = [Version]"5.2.0",
    [string]$BlenderUserResources = "work/blender-user-resources",
    [switch]$SaveBlend,
    [switch]$SkipBlueprint
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepositoryRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$GenerateModelScript = Join-Path $PSScriptRoot "generate-model.ps1"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$RunStartedAt = [DateTime]::UtcNow
$RunId = $RunStartedAt.ToString("yyyyMMddTHHmmssfffZ")

function Resolve-RepositoryPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    if ([System.IO.Path]::IsPathRooted($Path)) {
        return [System.IO.Path]::GetFullPath($Path)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $RepositoryRoot $Path))
}

function Get-RepositoryRelativePath {
    param([Parameter(Mandatory = $true)][string]$Path)

    $basePath = $RepositoryRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    $baseUri = New-Object System.Uri($basePath)
    $pathUri = New-Object System.Uri([System.IO.Path]::GetFullPath($Path))
    return [System.Uri]::UnescapeDataString($baseUri.MakeRelativeUri($pathUri).ToString()).Replace('\', '/')
}

function Get-PropertyValue {
    param(
        [Parameter(Mandatory = $true)]$InputObject,
        [Parameter(Mandatory = $true)][string]$Name
    )

    if ($null -eq $InputObject) {
        return $null
    }
    $property = $InputObject.PSObject.Properties[$Name]
    if ($null -eq $property) {
        return $null
    }
    return $property.Value
}

function Get-NormalizedStringArray {
    param($Value)

    if ($null -eq $Value) {
        return @()
    }
    return @($Value) |
        ForEach-Object { [string]$_ } |
        ForEach-Object { $_.Trim() } |
        Where-Object { $_ }
}

function New-StringSet {
    param([string[]]$Values)

    $set = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($value in @($Values)) {
        if (-not [string]::IsNullOrWhiteSpace($value)) {
            [void]$set.Add($value.Trim())
        }
    }
    return ,$set
}

function Get-SafeFileStem {
    param([Parameter(Mandatory = $true)][string]$Value)

    $safe = [regex]::Replace($Value, '[^A-Za-z0-9._-]+', '-')
    $safe = $safe.Trim('-', '.')
    if (-not $safe) {
        return "item"
    }
    return $safe
}

function Write-TextLog {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string[]]$Lines
    )

    [System.IO.Directory]::CreateDirectory((Split-Path $Path -Parent)) | Out-Null
    [System.IO.File]::WriteAllLines($Path, $Lines, $Utf8NoBom)
}

function Read-CatalogModels {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return @()
    }
    $catalog = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($catalog -is [System.Array]) {
        return @($catalog)
    }
    if ($catalog.PSObject.Properties.Name -contains "models") {
        return @($catalog.models)
    }
    if ($catalog.PSObject.Properties.Name -contains "assets") {
        return @($catalog.assets)
    }
    return @()
}

function Write-Catalog {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)]$ModelMap
    )

    $models = @($ModelMap.Values | Sort-Object { [string]$_.id })
    $catalog = [ordered]@{
        schemaVersion = 1
        generatedAt = [DateTime]::UtcNow.ToString("o")
        models = $models
    }
    $json = $catalog | ConvertTo-Json -Depth 30
    [System.IO.File]::WriteAllText($Path, $json + [Environment]::NewLine, $Utf8NoBom)
}

function New-Result {
    param(
        [Parameter(Mandatory = $true)]$Item,
        [Parameter(Mandatory = $true)][string]$Status,
        [Parameter(Mandatory = $true)][DateTime]$StartedAt,
        [Parameter(Mandatory = $true)][DateTime]$CompletedAt,
        [int]$ExitCode = 0,
        [string]$ErrorMessage,
        [string[]]$Artifacts = @()
    )

    return [PSCustomObject][ordered]@{
        index = $Item.Index
        id = $Item.Id
        name = $Item.Name
        room = @($Item.Rooms)
        specPath = $Item.SpecPath
        status = $Status
        startedAt = $StartedAt.ToString("o")
        completedAt = $CompletedAt.ToString("o")
        durationSeconds = [Math]::Round(($CompletedAt - $StartedAt).TotalSeconds, 3)
        exitCode = $ExitCode
        logPath = $Item.LogRelativePath
        artifacts = @($Artifacts)
        error = $ErrorMessage
    }
}

if (-not (Test-Path -LiteralPath $GenerateModelScript -PathType Leaf)) {
    throw "Model generator does not exist: $GenerateModelScript"
}

$ResolvedInventory = Resolve-RepositoryPath $Inventory
$ResolvedOutputDirectory = Resolve-RepositoryPath $OutputDirectory
$ResolvedReport = Resolve-RepositoryPath $Report
$ResolvedLogDirectory = Resolve-RepositoryPath $LogDirectory
$ResolvedBlenderUserResources = Resolve-RepositoryPath $BlenderUserResources
$ResolvedStageRoot = Join-Path $RepositoryRoot ("work/collection-stage/" + $RunId)
$CatalogPath = Join-Path $ResolvedOutputDirectory "catalog.json"

if (-not (Test-Path -LiteralPath $ResolvedInventory -PathType Leaf)) {
    throw "Inventory does not exist: $ResolvedInventory"
}

[System.IO.Directory]::CreateDirectory($ResolvedOutputDirectory) | Out-Null
[System.IO.Directory]::CreateDirectory((Split-Path $ResolvedReport -Parent)) | Out-Null
[System.IO.Directory]::CreateDirectory($ResolvedLogDirectory) | Out-Null
[System.IO.Directory]::CreateDirectory($ResolvedStageRoot) | Out-Null

$inventoryData = Get-Content -LiteralPath $ResolvedInventory -Raw -Encoding UTF8 | ConvertFrom-Json
$inventoryItems = @(Get-PropertyValue -InputObject $inventoryData -Name "items")
if ($inventoryItems.Count -eq 0) {
    throw "Inventory must contain a non-empty items array: $ResolvedInventory"
}
$declaredTargetCount = Get-PropertyValue -InputObject $inventoryData -Name "targetCount"
if ($null -ne $declaredTargetCount) {
    $parsedTargetCount = 0
    if (-not [int]::TryParse([string]$declaredTargetCount, [ref]$parsedTargetCount) -or $parsedTargetCount -le 0) {
        throw "Inventory targetCount must be a positive integer."
    }
    if ($inventoryItems.Count -ne $parsedTargetCount) {
        throw "Inventory declares targetCount $parsedTargetCount but contains $($inventoryItems.Count) items."
    }
}

$idFilter = New-StringSet -Values $Id
$roomFilter = New-StringSet -Values $Room
$resolvedItems = New-Object System.Collections.Generic.List[object]

for ($index = 0; $index -lt $inventoryItems.Count; $index++) {
    $rawItem = $inventoryItems[$index]
    $specPathValue = [string](Get-PropertyValue -InputObject $rawItem -Name "specPath")
    if ([string]::IsNullOrWhiteSpace($specPathValue)) {
        throw "Inventory item at index $index is missing specPath."
    }

    $resolvedSpec = Resolve-RepositoryPath $specPathValue
    $specData = $null
    if (Test-Path -LiteralPath $resolvedSpec -PathType Leaf) {
        try {
            $specData = Get-Content -LiteralPath $resolvedSpec -Raw -Encoding UTF8 | ConvertFrom-Json
        }
        catch {
            throw "Unable to parse spec for inventory item $index at $resolvedSpec`: $($_.Exception.Message)"
        }
    }

    $itemId = [string](Get-PropertyValue -InputObject $rawItem -Name "id")
    if ([string]::IsNullOrWhiteSpace($itemId) -and $null -ne $specData) {
        $itemId = [string](Get-PropertyValue -InputObject $specData -Name "id")
    }
    if ([string]::IsNullOrWhiteSpace($itemId)) {
        $itemId = Split-Path (Split-Path $resolvedSpec -Parent) -Leaf
    }
    if ([string]::IsNullOrWhiteSpace($itemId)) {
        $itemId = "item-$($index + 1)"
    }

    $itemName = [string](Get-PropertyValue -InputObject $rawItem -Name "name")
    if ([string]::IsNullOrWhiteSpace($itemName)) {
        $itemName = [string](Get-PropertyValue -InputObject $rawItem -Name "nameEn")
    }
    if ([string]::IsNullOrWhiteSpace($itemName) -and $null -ne $specData) {
        $itemName = [string](Get-PropertyValue -InputObject $specData -Name "name")
    }
    if ([string]::IsNullOrWhiteSpace($itemName)) {
        $itemName = $itemId
    }

    $rooms = @(Get-NormalizedStringArray (Get-PropertyValue -InputObject $rawItem -Name "room"))
    if ($rooms.Count -eq 0) {
        $rooms = @(Get-NormalizedStringArray (Get-PropertyValue -InputObject $rawItem -Name "rooms"))
    }
    if ($rooms.Count -eq 0 -and $null -ne $specData) {
        $metadata = Get-PropertyValue -InputObject $specData -Name "metadata"
        $rooms = @(Get-NormalizedStringArray (Get-PropertyValue -InputObject $metadata -Name "room"))
    }

    if ($idFilter.Count -gt 0 -and -not $idFilter.Contains($itemId)) {
        continue
    }
    if ($roomFilter.Count -gt 0) {
        $roomMatch = $false
        foreach ($itemRoom in $rooms) {
            if ($roomFilter.Contains($itemRoom)) {
                $roomMatch = $true
                break
            }
        }
        if (-not $roomMatch) {
            continue
        }
    }

    $safeStem = "{0:D3}-{1}" -f ($index + 1), (Get-SafeFileStem $itemId)
    $logPath = Join-Path $ResolvedLogDirectory "$safeStem.log"
    $logRelativePath = Get-RepositoryRelativePath $logPath
    $stageDirectory = Join-Path $ResolvedStageRoot $safeStem
    $stageOutputDirectory = Join-Path $stageDirectory "models"
    $stageBlenderResources = Join-Path $stageDirectory "blender-user-resources"

    $resolvedItems.Add([PSCustomObject]@{
        Index = $index
        Id = $itemId
        Name = $itemName
        Rooms = @($rooms)
        SpecPath = $specPathValue.Replace('\', '/')
        ResolvedSpec = $resolvedSpec
        Exists = (Test-Path -LiteralPath $resolvedSpec -PathType Leaf)
        LogPath = $logPath
        LogRelativePath = $logRelativePath
        StageDirectory = $stageDirectory
        StageOutputDirectory = $stageOutputDirectory
        StageBlenderResources = $stageBlenderResources
    })
}

if ($resolvedItems.Count -eq 0) {
    throw "No inventory items matched the supplied Id and Room filters."
}

$duplicates = @($resolvedItems | Group-Object Id | Where-Object Count -gt 1)
if ($duplicates.Count -gt 0) {
    $duplicateIds = ($duplicates | ForEach-Object Name) -join ", "
    throw "Selected inventory items contain duplicate ids: $duplicateIds"
}

$previousSuccess = @{}
if ($Resume -and (Test-Path -LiteralPath $ResolvedReport -PathType Leaf)) {
    try {
        $previousReport = Get-Content -LiteralPath $ResolvedReport -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($previousItem in @(Get-PropertyValue -InputObject $previousReport -Name "items")) {
            $previousId = [string](Get-PropertyValue -InputObject $previousItem -Name "id")
            $previousStatus = [string](Get-PropertyValue -InputObject $previousItem -Name "status")
            if ($previousId -and $previousStatus -in @("success", "skipped")) {
                $previousSuccess[$previousId.ToLowerInvariant()] = $true
            }
        }
    }
    catch {
        Write-Warning "Resume report could not be read and will be ignored: $($_.Exception.Message)"
    }
}

$modelMap = New-Object 'System.Collections.Generic.Dictionary[string,object]' ([System.StringComparer]::OrdinalIgnoreCase)
foreach ($model in @(Read-CatalogModels -Path $CatalogPath)) {
    $catalogId = [string](Get-PropertyValue -InputObject $model -Name "id")
    if ($catalogId) {
        $modelMap[$catalogId] = $model
    }
}

$results = New-Object System.Collections.Generic.List[object]
$workItems = New-Object System.Collections.Generic.Queue[object]

foreach ($item in $resolvedItems) {
    if (-not $item.Exists) {
        $now = [DateTime]::UtcNow
        Write-TextLog -Path $item.LogPath -Lines @(
            "status=missing",
            "id=$($item.Id)",
            "spec=$($item.ResolvedSpec)",
            "message=Spec file does not exist."
        )
        $results.Add((New-Result -Item $item -Status "missing" -StartedAt $now -CompletedAt $now -ExitCode 2 -ErrorMessage "Spec file does not exist: $($item.ResolvedSpec)"))
        continue
    }

    $glbPath = Join-Path $ResolvedOutputDirectory "$($item.Id).glb"
    $resumeKey = $item.Id.ToLowerInvariant()
    if ($Resume -and $previousSuccess.ContainsKey($resumeKey) -and (Test-Path -LiteralPath $glbPath -PathType Leaf)) {
        $now = [DateTime]::UtcNow
        Write-TextLog -Path $item.LogPath -Lines @(
            "status=skipped",
            "id=$($item.Id)",
            "spec=$($item.ResolvedSpec)",
            "message=Resume found a prior success and an existing GLB."
        )
        $artifact = Get-RepositoryRelativePath $glbPath
        $results.Add((New-Result -Item $item -Status "skipped" -StartedAt $now -CompletedAt $now -Artifacts @($artifact)))
        continue
    }

    $workItems.Enqueue($item)
}

$worker = {
    param(
        $Item,
        [string]$Generator,
        [string]$BlenderPath,
        [string]$MinimumVersion,
        [bool]$ShouldSaveBlend,
        [bool]$ShouldSkipBlueprint
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = "Stop"
    $startedAt = [DateTime]::UtcNow
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("startedAt=$($startedAt.ToString('o'))")
    $lines.Add("id=$($Item.Id)")
    $lines.Add("spec=$($Item.ResolvedSpec)")

    try {
        [System.IO.Directory]::CreateDirectory($Item.StageOutputDirectory) | Out-Null
        [System.IO.Directory]::CreateDirectory($Item.StageBlenderResources) | Out-Null
        $arguments = @{
            Spec = $Item.ResolvedSpec
            OutputDirectory = $Item.StageOutputDirectory
            MinimumBlenderVersion = [Version]$MinimumVersion
            BlenderUserResources = $Item.StageBlenderResources
            SaveBlend = $ShouldSaveBlend
            SkipBlueprint = $ShouldSkipBlueprint
        }
        if (-not [string]::IsNullOrWhiteSpace($BlenderPath)) {
            $arguments.BlenderExecutable = $BlenderPath
        }

        & $Generator @arguments *>&1 | ForEach-Object { $lines.Add([string]$_) }
        $completedAt = [DateTime]::UtcNow
        $lines.Add("completedAt=$($completedAt.ToString('o'))")
        $lines.Add("status=success")
        [System.IO.File]::WriteAllLines($Item.LogPath, $lines, (New-Object System.Text.UTF8Encoding($false)))
        return [PSCustomObject]@{
            Item = $Item
            Success = $true
            StartedAt = $startedAt
            CompletedAt = $completedAt
            ErrorMessage = $null
        }
    }
    catch {
        $completedAt = [DateTime]::UtcNow
        $message = $_.Exception.Message
        $lines.Add("completedAt=$($completedAt.ToString('o'))")
        $lines.Add("status=failed")
        $lines.Add("error=$message")
        if ($_.ScriptStackTrace) {
            $lines.Add("stack=$($_.ScriptStackTrace)")
        }
        [System.IO.File]::WriteAllLines($Item.LogPath, $lines, (New-Object System.Text.UTF8Encoding($false)))
        return [PSCustomObject]@{
            Item = $Item
            Success = $false
            StartedAt = $startedAt
            CompletedAt = $completedAt
            ErrorMessage = $message
        }
    }
}

$runningJobs = @{}

function Publish-WorkerResult {
    param([Parameter(Mandatory = $true)]$WorkerResult)

    $item = $WorkerResult.Item
    if (-not $WorkerResult.Success) {
        $results.Add((New-Result -Item $item -Status "failed" -StartedAt $WorkerResult.StartedAt -CompletedAt $WorkerResult.CompletedAt -ExitCode 1 -ErrorMessage $WorkerResult.ErrorMessage))
        return
    }

    try {
        $stageCatalogPath = Join-Path $item.StageOutputDirectory "catalog.json"
        $stageModels = @(Read-CatalogModels -Path $stageCatalogPath)
        $modelRecord = $stageModels | Where-Object { [string]$_.id -eq $item.Id } | Select-Object -First 1
        if ($null -eq $modelRecord) {
            throw "Generator completed without a catalog record for $($item.Id)."
        }

        $artifacts = New-Object System.Collections.Generic.List[string]
        foreach ($file in @(Get-ChildItem -LiteralPath $item.StageOutputDirectory -File)) {
            if ($file.Name -eq "catalog.json") {
                continue
            }
            $destination = Join-Path $ResolvedOutputDirectory $file.Name
            Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
            $artifacts.Add((Get-RepositoryRelativePath $destination))
        }
        if (-not (Test-Path -LiteralPath (Join-Path $ResolvedOutputDirectory "$($item.Id).glb") -PathType Leaf)) {
            throw "Generator completed without publishing $($item.Id).glb."
        }

        $modelMap[$item.Id] = $modelRecord
        Write-Catalog -Path $CatalogPath -ModelMap $modelMap
        $results.Add((New-Result -Item $item -Status "success" -StartedAt $WorkerResult.StartedAt -CompletedAt $WorkerResult.CompletedAt -Artifacts @($artifacts)))
    }
    catch {
        $message = "Publishing generated artifacts failed: $($_.Exception.Message)"
        Add-Content -LiteralPath $item.LogPath -Value @("status=failed-publish", "error=$message") -Encoding UTF8
        $results.Add((New-Result -Item $item -Status "failed" -StartedAt $WorkerResult.StartedAt -CompletedAt ([DateTime]::UtcNow) -ExitCode 1 -ErrorMessage $message))
    }
}

try {
    while ($workItems.Count -gt 0 -or $runningJobs.Count -gt 0) {
        while ($workItems.Count -gt 0 -and $runningJobs.Count -lt $Parallelism) {
            $item = $workItems.Dequeue()
            $job = Start-Job -ScriptBlock $worker -ArgumentList @(
                $item,
                $GenerateModelScript,
                $BlenderExecutable,
                $MinimumBlenderVersion.ToString(),
                [bool]$SaveBlend,
                [bool]$SkipBlueprint
            )
            $runningJobs[$job.Id] = $job
            Write-Host "[$($item.Id)] queued as job $($job.Id)"
        }

        if ($runningJobs.Count -eq 0) {
            continue
        }

        $completedJob = Wait-Job -Job @($runningJobs.Values) -Any
        $workerResult = Receive-Job -Job $completedJob
        [void]$runningJobs.Remove($completedJob.Id)
        Remove-Job -Job $completedJob -Force

        if ($null -eq $workerResult) {
            throw "Worker job $($completedJob.Id) completed without a result."
        }
        Publish-WorkerResult -WorkerResult @($workerResult)[-1]
    }
}
finally {
    foreach ($job in @($runningJobs.Values)) {
        Stop-Job -Job $job -ErrorAction SilentlyContinue
        Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
    }
}

$orderedResults = @($results | Sort-Object index)
$counts = [ordered]@{
    total = $orderedResults.Count
    success = @($orderedResults | Where-Object status -eq "success").Count
    skipped = @($orderedResults | Where-Object status -eq "skipped").Count
    missing = @($orderedResults | Where-Object status -eq "missing").Count
    failed = @($orderedResults | Where-Object status -eq "failed").Count
}
$RunCompletedAt = [DateTime]::UtcNow
$reportData = [ordered]@{
    schemaVersion = 1
    runId = $RunId
    inventory = Get-RepositoryRelativePath $ResolvedInventory
    startedAt = $RunStartedAt.ToString("o")
    completedAt = $RunCompletedAt.ToString("o")
    durationSeconds = [Math]::Round(($RunCompletedAt - $RunStartedAt).TotalSeconds, 3)
    parallelism = $Parallelism
    resume = [bool]$Resume
    allowMissingSpecs = [bool]$AllowMissingSpecs
    filters = [ordered]@{
        ids = @($Id)
        rooms = @($Room)
    }
    inventoryCount = $inventoryItems.Count
    selectedCount = $resolvedItems.Count
    counts = $counts
    items = $orderedResults
}
$reportJson = $reportData | ConvertTo-Json -Depth 30
[System.IO.File]::WriteAllText($ResolvedReport, $reportJson + [Environment]::NewLine, $Utf8NoBom)

Write-Host "Collection run complete: $($counts.success) success, $($counts.skipped) skipped, $($counts.missing) missing, $($counts.failed) failed."
Write-Host "Report: $ResolvedReport"

if ($counts.failed -gt 0) {
    throw "$($counts.failed) collection item(s) failed. See $ResolvedReport and per-item logs."
}
if ($counts.missing -gt 0 -and -not $AllowMissingSpecs) {
    throw "$($counts.missing) collection spec(s) are missing. Re-run with -AllowMissingSpecs to allow an incomplete inventory."
}
