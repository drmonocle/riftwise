# Starts the stats build (task RiftWiseStatsBuild) whenever the game database has changed since the last build,
# so new results show up on the stats pages within minutes instead of the next morning.
# Run every 10 minutes by task RiftWiseStatsWatch on HomeServer (installed by hs_stats_watch_install.ps1).
#
# Waits until the database has been quiet for 5 minutes and none of the jobs that write it are running,
# defers during the 02:45-05:30 nightly ingest window until TwitchBotNightlyCatalog has completed for the day,
# leaves at least 60 minutes between builds, and still builds once a day if nothing changed.
$ErrorActionPreference = "Stop"
$Build = "RiftWiseStatsBuild"
$Writers = "TwitchBotNightlyCatalog", "Claude-LeNightly", "Claude-LpScheduleRefresh", "Claude-OeDailyRefresh", "Claude-LpWeeklyRefresh", "Claude-LpRosterRefresh", "RiftWisePhotos"
$Data = "C:\Users\TV\twitch_bot\data"
$Files = "pro_games_catalog.db", "lp_all_games.db"
$Log = "C:\Scripts\riftwise\stats_watch.log"
$Quiet = [TimeSpan]::FromMinutes(5)
$MinGap = [TimeSpan]::FromMinutes(60)
$Daily = [TimeSpan]::FromHours(22)

function Say($msg) {
    if ((Test-Path $Log) -and (Get-Item $Log).Length -gt 1MB) { Move-Item $Log "$Log.old" -Force }
    Add-Content -Path $Log -Value ("{0:yyyy-MM-dd HH:mm} {1}" -f (Get-Date), $msg)
}

try {
    $movesScript = "C:\Sites\riftwise-build\scripts\refresh_moves.ps1"
    $movesLive = "C:\inetpub\wwwroot\riftwise\stats\moves-live.json"
    $latestJson = "C:\inetpub\wwwroot\riftwise\stats\latest.json"
    $catDb = Join-Path $Data "pro_games_catalog.db"
    $catWal = Get-Item "$catDb-wal" -ErrorAction SilentlyContinue
    $catInputs = @($movesScript, $latestJson, $catDb)
    if ($catWal -and $catWal.Length -gt 0) { $catInputs += $catWal.FullName }
    if ((Test-Path $movesScript) -and (Test-Path $latestJson) -and -not (Test-Path "$catDb-journal")) {
        try {
            $mlTime = if (Test-Path $movesLive) { (Get-Item $movesLive).LastWriteTime } else { [datetime]::MinValue }
            $srcMax = (Get-Item $catInputs -ErrorAction SilentlyContinue | Measure-Object LastWriteTime -Maximum).Maximum
            $walSettled = (-not $catWal) -or ($catWal.Length -eq 0) -or (((Get-Date) - $catWal.LastWriteTime).TotalSeconds -ge 10)
            if ($walSettled -and (-not (Test-Path $movesLive) -or ($srcMax -and $srcMax -gt $mlTime))) {
                & $movesScript
                Say "refreshed moves-live.json"
            }
        } catch {
            Say "moves-live warning: $($_.Exception.Message)"
        }
    }
    $task = Get-ScheduledTask -TaskName $Build
    if ($task.State -eq "Running") { exit 0 }
    foreach ($w in $Writers) {
        $t = Get-ScheduledTask -TaskName $w -ErrorAction SilentlyContinue
        if ($t -and $t.State -eq "Running") { exit 0 }
    }
    $now = Get-Date
    if ($now.TimeOfDay -ge [TimeSpan]"02:45:00" -and $now.TimeOfDay -lt [TimeSpan]"05:30:00") {
        $nightly = Get-ScheduledTask -TaskName "TwitchBotNightlyCatalog" -ErrorAction SilentlyContinue
        if ($nightly) {
            $nLast = ($nightly | Get-ScheduledTaskInfo).LastRunTime
            if (-not $nLast -or $nLast.Date -lt $now.Date) { exit 0 }
        }
    }
    $changed = [datetime]::MinValue
    foreach ($f in $Files) {
        $p = Join-Path $Data $f
        if (Test-Path "$p-journal") { exit 0 }  # something is writing it right now
        $wal = Get-Item "$p-wal" -ErrorAction SilentlyContinue
        if ($wal -and $wal.Length -gt 0 -and ((Get-Date) - $wal.LastWriteTime).TotalMinutes -lt 3) { exit 0 }  # WAL written recently
        if (Test-Path $p) {
            $m = (Get-Item $p).LastWriteTime
            if ($m -gt $changed) { $m_dt = $m; $changed = $m_dt }
        }
        if ($wal -and $wal.Length -gt 0 -and $wal.LastWriteTime -gt $changed) {
            $changed = $wal.LastWriteTime
        }
    }
    $last = ($task | Get-ScheduledTaskInfo).LastRunTime
    if (-not $last -or $last.Year -lt 2000) { $last = [datetime]::MinValue }
    $scriptMod = (Get-ChildItem "C:\Scripts\riftwise\*.py", "C:\Scripts\riftwise\bak-*" -ErrorAction SilentlyContinue | Measure-Object LastWriteTime -Maximum).Maximum
    $builtStart = [datetime]::MinValue
    $latestFile = "C:\inetpub\wwwroot\riftwise\stats\latest.json"
    if (Test-Path $latestFile) {
        try {
            $lj = Get-Content $latestFile -Raw | ConvertFrom-Json
            if ($lj -and $lj.version -match '^\d{14}$') {
                $builtStart = [datetime]::ParseExact($lj.version, 'yyyyMMddHHmmss', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal).ToLocalTime()
            }
        } catch { }
    }
    $why = $null
    $scriptUpdate = $false
    if ($changed -gt $last -and $now - $changed -ge $Quiet) { $why = "database changed at {0:HH:mm}" -f $changed }
    elseif ($scriptMod -and ($scriptMod -gt $last -or ($builtStart.Year -gt 2000 -and $scriptMod -gt $builtStart)) -and $now - $scriptMod -ge $Quiet) {
        $why = "stats scripts updated at {0:HH:mm}" -f $scriptMod
        $scriptUpdate = $true
    }
    elseif ($now - $last -ge $Daily) { $why = "daily build" }
    if (-not $why) { exit 0 }
    if (-not $scriptUpdate -and ($now - $last -lt $MinGap)) { exit 0 }
    Start-ScheduledTask -TaskName $Build
    Say ("started build ($why; last build {0:yyyy-MM-dd HH:mm})" -f $last)
} catch {
    Say "error: $($_.Exception.Message)"
    exit 1
}
