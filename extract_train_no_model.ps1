# ============================================================
# extract_train_no_model.ps1
# Run AFTER all train.7z.001 – train.7z.010 are downloaded.
#
# What it does:
#   1. Extract train.7z.001 (7-Zip handles the full multi-volume)
#   2. Copy everything EXCEPT lung_model.joblib → train_no_model\
# ============================================================

$SevenZip    = "C:\Program Files\7-Zip\7z.exe"
$ArchivePart = "C:\Users\compu\Downloads\train.7z.001"   # first part
$ExtractTo   = "C:\Users\compu\Downloads\train_extracted"
$NoModelDir  = "D:\++Project\2026-Auscura\Auscura - Concept\train_no_model"

# ── 1. Verify all parts exist ─────────────────────────────────────────────
Write-Host "`n[1/3] Checking archive parts..."
$missing = @()
1..10 | ForEach-Object {
    $part = "C:\Users\compu\Downloads\train.7z.$($_.ToString('000'))"
    if (-not (Test-Path $part)) { $missing += $part }
}
if ($missing.Count -gt 0) {
    Write-Host "ERROR: Missing parts:" -ForegroundColor Red
    $missing | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
    exit 1
}
Write-Host "  All 10 parts found OK." -ForegroundColor Green

# ── 2. Extract ────────────────────────────────────────────────────────────
Write-Host "`n[2/3] Extracting to $ExtractTo ..."
New-Item -ItemType Directory -Path $ExtractTo -Force | Out-Null
& $SevenZip x $ArchivePart "-o$ExtractTo" -y
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: 7-Zip extraction failed (exit $LASTEXITCODE)" -ForegroundColor Red
    exit 1
}
Write-Host "  Extraction complete." -ForegroundColor Green

# ── 3. Copy everything EXCEPT lung_model.joblib ───────────────────────────
Write-Host "`n[3/3] Copying to $NoModelDir (excluding lung_model.joblib)..."
New-Item -ItemType Directory -Path $NoModelDir -Force | Out-Null

$EXCLUDE_PATTERNS = @("lung_model.joblib", "__pycache__")

Get-ChildItem $ExtractTo -Recurse | ForEach-Object {
    $skip = $false
    foreach ($pat in $EXCLUDE_PATTERNS) {
        if ($_.Name -like $pat) { $skip = $true; break }
    }
    if ($skip) {
        Write-Host "  [SKIP] $($_.Name)" -ForegroundColor DarkYellow
        return
    }

    $rel  = $_.FullName.Substring($ExtractTo.Length).TrimStart('\')
    $dest = Join-Path $NoModelDir $rel

    if ($_.PSIsContainer) {
        New-Item -ItemType Directory -Path $dest -Force | Out-Null
    } else {
        Copy-Item $_.FullName -Destination $dest -Force
        Write-Host "  [COPY] $rel"
    }
}

Write-Host "`nDone! Folder without model: $NoModelDir" -ForegroundColor Cyan
Write-Host "AI service with model:       D:\++Project\2026-Auscura\Auscura - Concept\ai_service_deploy" -ForegroundColor Cyan
