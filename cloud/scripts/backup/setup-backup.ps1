# One-time setup for E-Kabarangay backups on this PC. Safe to re-run.
#   powershell -ExecutionPolicy Bypass -File scripts\backup\setup-backup.ps1
#
# 1. Creates C:\E-kabarangay_Backup\Full Backup and \Incremental Backup
# 2. Registers the "E-Kabarangay Incremental Backup" task: Monday-Saturday at 5:00 PM
#    (runs as soon as possible afterwards if the PC was off or asleep at 5:00 PM)
# 3. Starts the local backup service used by the admin "Backup" button, now and at every log-on
$ErrorActionPreference = 'Stop'

$here     = Split-Path -Parent $MyInvocation.MyCommand.Path
$cloudDir = Split-Path -Parent (Split-Path -Parent $here)
$runner   = Join-Path $here 'run-hidden.vbs'
$root     = 'C:\E-kabarangay_Backup'
$taskName = 'E-Kabarangay Incremental Backup'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js was not found in PATH. Install Node.js 20 or newer, then run this script again.'
}
if (-not (Test-Path (Join-Path $cloudDir 'node_modules\@supabase\supabase-js'))) {
    Write-Host 'Installing dependencies (npm install)...'
    Push-Location $cloudDir; try { npm install --no-fund --no-audit | Out-Null } finally { Pop-Location }
}

# 1. Folders
foreach ($dir in @($root, (Join-Path $root 'Full Backup'), (Join-Path $root 'Incremental Backup'))) {
    try {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        Write-Host "Folder ready: $dir"
    } catch {
        throw "Cannot create folder '$dir': $($_.Exception.Message)"
    }
}

# 2. Daily incremental backup, Monday-Saturday 5:00 PM
$action   = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$runner`" backup.mjs incremental scheduled" -WorkingDirectory $cloudDir
$trigger  = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday, Saturday -At '5:00 PM'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit (New-TimeSpan -Hours 1) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
    -Description 'E-Kabarangay: incremental database backup to C:\E-kabarangay_Backup\Incremental Backup (Mon-Sat 5:00 PM).' -Force | Out-Null
Write-Host "Scheduled task registered: '$taskName' (Mon-Sat 5:00 PM)"

# 3. Backup service for the Backup button: start at log-on (Startup folder) and now
$startup  = [Environment]::GetFolderPath('Startup')
$lnkPath  = Join-Path $startup 'E-Kabarangay Backup Service.lnk'
$shell    = New-Object -ComObject WScript.Shell
$lnk      = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath       = 'wscript.exe'
$lnk.Arguments        = "`"$runner`" backup-agent.mjs"
$lnk.WorkingDirectory = $cloudDir
$lnk.Description      = 'E-Kabarangay local backup service (Backup button)'
$lnk.Save()
Write-Host "Backup service will start at log-on: $lnkPath"

$running = $false
try { $running = (Invoke-RestMethod -Uri 'http://127.0.0.1:47615/status' -TimeoutSec 2).ok } catch {}
if (-not $running) {
    Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$runner`" backup-agent.mjs" -WorkingDirectory $cloudDir
    Start-Sleep -Seconds 2
    try { $running = (Invoke-RestMethod -Uri 'http://127.0.0.1:47615/status' -TimeoutSec 3).ok } catch {}
}
if ($running) { Write-Host 'Backup service is running on http://127.0.0.1:47615' }
else { Write-Warning "Backup service did not answer. Check $root\backup.log" }
