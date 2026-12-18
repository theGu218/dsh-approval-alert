param(
  [string]$Title = 'DSH',
  [string]$Body = '',
  [string]$TrustPath = '',
  [string]$LaunchUrl = '',
  [string]$Uri = ''
)

# DSH approval alert - Windows toast helper (WinRT, zero third-party deps).
# Two roles in one file:
#   normal:   -Title/-Body/-TrustPath/-LaunchUrl -> show a toast. Click activation uses
#             our URI protocol WITHOUT carrying any target; the launcher resolves the
#             trusted target from registry values written here (A2 hardening).
#   launcher: -Uri "dsh-approval-alert:open" -> shell invokes us on toast click; we read
#             TrustedExe / LaunchUrl from HKCU and Start-Process only those.
# Registry writes are HKCU-only (no admin) and idempotent: values/command are refreshed
# whenever they differ (plugin upgrades / moves, C2).
# Any failure prints toast:fail and exits 0 - toast is a best-effort channel.

$ErrorActionPreference = 'Stop'
$script = $PSCommandPath
$aumid = 'com.thegu218.dsh-approval-alert'
$protoKey = 'HKCU:\Software\Classes\dsh-approval-alert'

# ---------------------------------------------------------------- launcher mode
if ($Uri -ne '')
{
  try
  {
    $exe = (Get-ItemProperty -Path $protoKey -Name 'TrustedExe' -ErrorAction SilentlyContinue).TrustedExe
    $url = (Get-ItemProperty -Path $protoKey -Name 'LaunchUrl' -ErrorAction SilentlyContinue).LaunchUrl
    if ($exe -and ($exe -match '(^|[\\/])DeepSeek Harness\.exe$') -and (Test-Path -LiteralPath $exe))
    {
      Start-Process -FilePath $exe
    }
    elseif ($url -and $url -match '^https?://')
    {
      Start-Process $url
    }
  }
  catch { }
  exit 0
}

# ---------------------------------------------------------------- idempotent registration
try
{
  $aumidKey = "HKCU:\Software\Classes\AppUserModelId\$aumid"
  if (-not (Test-Path $aumidKey))
  {
    New-Item -Path $aumidKey -Force | Out-Null
    New-ItemProperty -Path $aumidKey -Name 'DisplayName' -Value 'DSH 待授权提醒' -PropertyType String -Force | Out-Null
  }
  $cmdKey = "$protoKey\shell\open\command"
  if (-not (Test-Path $cmdKey)) { New-Item -Path $cmdKey -Force | Out-Null }
  if (-not (Test-Path $protoKey)) { New-Item -Path $protoKey -Force | Out-Null }
  $want = '"powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $script + '" -Uri "%1"'
  $have = (Get-ItemProperty -Path $cmdKey -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
  if ($have -ne $want)
  {
    New-ItemProperty -Path $cmdKey -Name '(default)' -Value $want -PropertyType String -Force | Out-Null
  }
  $proto = Get-ItemProperty -Path $protoKey -ErrorAction SilentlyContinue
  if ($proto.'URL Protocol' -ne '')
  {
    New-ItemProperty -Path $protoKey -Name '(default)' -Value 'URL:DSH Approval Alert' -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $protoKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
  }
  $hasTrust = $false
  if ($TrustPath -ne '' -and ($TrustPath -match '(^|[\\/])DeepSeek Harness\.exe$'))
  {
    New-ItemProperty -Path $protoKey -Name 'TrustedExe' -Value $TrustPath -PropertyType String -Force | Out-Null
    $hasTrust = $true
  }
  else
  {
    Remove-ItemProperty -Path $protoKey -Name 'TrustedExe' -ErrorAction SilentlyContinue
  }
  $hasUrl = $false
  if ($LaunchUrl -ne '' -and ($LaunchUrl -match '^https?://'))
  {
    New-ItemProperty -Path $protoKey -Name 'LaunchUrl' -Value $LaunchUrl -PropertyType String -Force | Out-Null
    $hasUrl = $true
  }
  else
  {
    Remove-ItemProperty -Path $protoKey -Name 'LaunchUrl' -ErrorAction SilentlyContinue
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
  $toastOpen = if ($hasTrust -or $hasUrl) { '<toast activationType="protocol" launch="dsh-approval-alert:open">' } else { '<toast>' }
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($toastOpen + '<visual><binding template="ToastText02"><text id="1">' + $t + '</text><text id="2">' + $b + '</text></binding></visual></toast>')
  $toastObj = [Windows.UI.Notifications.ToastNotification]::new($xml)
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toastObj)
  Write-Output 'toast:ok'
}
catch
{
  Write-Output 'toast:fail'
}
exit 0