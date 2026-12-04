# One-time setup for E-Kabarangay backups on this PC. Safe to re-run (also after updates).
#   powershell -ExecutionPolicy Bypass -File scripts\backup\setup-backup.ps1
#
# 1. Creates C:\E-kabarangay_Backup\Full Backup and \Incremental Backup
# 2. Registers the "E-Kabarangay Incremental Backup" task: EVERY DAY at 5:00 PM Philippine Time,
#    with catch-up when the laptop is turned on / wakes up and the internet is back
#    (converted to this PC's time zone; runs as soon as possible afterwards if the PC was
#    off or asleep at that time)
# 3. (Re)starts the local backup service used by the admin "Backup" button, now and at every log-on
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

# 2. Daily incremental backup at 5:00 PM Philippine Time (UTC+8), expressed in this PC's local time
$pht = $null
foreach ($id in @('Singapore Standard Time', 'China Standard Time', 'W. Australia Standard Time')) {
    try { $pht = [TimeZoneInfo]::FindSystemTimeZoneById($id); break } catch {}
}
$phtToday = [DateTime]::SpecifyKind([DateTime]::Today.AddHours(17), [DateTimeKind]::Unspecified)
if ($pht) { $at = [TimeZoneInfo]::ConvertTime($phtToday, $pht, [TimeZoneInfo]::Local) }
else      { $at = $phtToday.AddHours(-8).Add([TimeZoneInfo]::Local.GetUtcOffset([DateTime]::UtcNow)) }
$atText = $at.ToString('h:mm tt')

# "backup.mjs due" backs up only if the last 5:00 PM slot is not backed up yet, and waits up to
# 90 minutes for the internet. Triggers: 5:00 PM, Windows log-on, and wake-up from sleep/hibernate,
# so a missed 5:00 PM backup runs as soon as the laptop is on and online again.
# (The backup service also checks every minute; a lock makes sure it runs only once per day.)
$action   = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$runner`" backup.mjs due 90" -WorkingDirectory $cloudDir
$daily    = New-ScheduledTaskTrigger -Daily -At $at
$logon    = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$evClass  = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace 'Root/Microsoft/Windows/TaskScheduler'
$wake     = New-CimInstance -CimClass $evClass -ClientOnly
$wake.Enabled      = $true
$wake.Subscription = '<QueryList><Query Id="0" Path="System"><Select Path="System">*[System[Provider[@Name=''Microsoft-Windows-Power-Troubleshooter''] and EventID=1]]</Select></Query></QueryList>'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($daily, $logon, $wake) -Settings $settings `
    -Description 'E-Kabarangay: daily incremental database backup at 5:00 PM Philippine Time (C:\E-kabarangay_Backup\Incremental Backup + Supabase Storage). If the laptop was off, asleep or offline at 5:00 PM, it runs as soon as the laptop is on and online again.' -Force | Out-Null
Write-Host "Scheduled task registered: '$taskName' (every day 5:00 PM PHT = $atText local time, plus catch-up at log-on / wake-up)"

# 3. Backup service for the Backup button: start at log-on (Startup folder) and (re)start now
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

# Stop an older copy of the service so the updated code is loaded
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -like '*backup-agent.mjs*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host "Stopped old backup service (PID $($_.ProcessId))" }
Start-Sleep -Seconds 1

Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$runner`" backup-agent.mjs" -WorkingDirectory $cloudDir
$running = $false
for ($i = 0; $i -lt 10 -and -not $running; $i++) {
    Start-Sleep -Seconds 1
    try { $running = (Invoke-RestMethod -Uri 'http://127.0.0.1:47615/status' -TimeoutSec 2).ok } catch {}
}
if ($running) { Write-Host 'Backup service is running on http://127.0.0.1:47615' }
else { Write-Warning "Backup service did not answer. Check $root\backup.log" }
