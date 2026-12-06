param(
  [string]$Title = 'DSH',
  [string]$Body = '',
  [string]$Launch = '',
  [string]$Uri = ''
)

# DSH approval alert - Windows toast helper (WinRT, zero third-party deps).
# Two roles in one file:
#   normal:  -Title/-Body/-Launch  -> show a toast; click opens -Launch via our URI protocol
#   launcher: -Uri "dsh-approval-alert:open?target=..." -> shell invokes us on toast click;
#             we validate the target and Start-Process it (Electron single-instance focuses
#             the existing DSH window).
# Registry writes are HKCU-only (no admin), idempotent.
# Any failure prints toast:fail and exits 0 - the caller treats toast as best-effort.

$ErrorActionPreference = 'Stop'
$script = $PSCommandPath

# ---------------------------------------------------------------- launcher mode
if ($Uri -ne '')
{
  try
  {
    $target = [uri]::UnescapeDataString(($Uri -replace '^.*target=', ''))
    $isUrl = $target -match '^https?://'
    $isDsh = $target -match '(^|[\\/])DeepSeek Harness\.exe$'
    if (-not ($isUrl -or $isDsh)) { exit 0 }  # refuse arbitrary targets from web pages
    if ($isUrl) { Start-Process $target } else { Start-Process -FilePath $target }
  }
  catch { }
  exit 0
}

# ---------------------------------------------------------------- one-time registration
try
{
  $aumid = 'com.thegu218.dsh-approval-alert'
  $aumidKey = "HKCU:\Software\Classes\AppUserModelId\$aumid"
  if (-not (Test-Path $aumidKey))
  {
    New-Item -Path $aumidKey -Force | Out-Null
    New-ItemProperty -Path $aumidKey -Name 'DisplayName' -Value 'DSH 待授权提醒' -PropertyType String -Force | Out-Null
  }
  $protoKey = 'HKCU:\Software\Classes\dsh-approval-alert'
  if (-not (Test-Path $protoKey))
  {
    New-Item -Path "$protoKey\shell\open\command" -Force | Out-Null
    New-ItemProperty -Path $protoKey -Name '(default)' -Value 'URL:DSH Approval Alert' -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $protoKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
    $cmd = '"powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "' + $script + '" -Uri "%1"'
    New-ItemProperty -Path "$protoKey\shell\open\command" -Name '(default)' -Value $cmd -PropertyType String -Force | Out-Null
  }
}
catch
{
  Write-Output 'toast:fail'
  exit 0
}

# ---------------------------------------------------------------- show toast
try
{
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null

  $esc = {
    param($s)
    return ([string]$s).Replace('&', '&amp;').Replace('<', '&lt;').Replace('>', '&gt;')
  }
  $t = & $esc $Title
  $b = & $esc $Body
  $launchAttr = ''
  if ($Launch -ne '')
  {
    $enc = [uri]::EscapeDataString($Launch)
    $launchAttr = ' activationType="protocol" launch="dsh-approval-alert:open?target=' + $enc + '"'
  }
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml('<toast' + $launchAttr + '><visual><binding template="ToastText02"><text id="1">' + $t + '</text><text id="2">' + $b + '</text></binding></visual></toast>')
  $toastObj = [Windows.UI.Notifications.ToastNotification]::new($xml)
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toastObj)
  Write-Output 'toast:ok'
}
catch
{
  Write-Output 'toast:fail'
}
exit 0