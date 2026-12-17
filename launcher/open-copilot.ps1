# Timesheet Copilot：打开专用 Edge 窗口，注入面板并常驻。
# 首次运行会常驻并把面板注入所有 TIM 页面；之后重复运行只切换窗口。
# 页面刷新/跳转后自动重新注入。只改页面，不保存、不提交。

$ErrorActionPreference = 'Stop'
$Here = $PSScriptRoot
$BundlePath = Join-Path $Here 'assets\timesheet-copilot.v1.1.js'
$LogPath = Join-Path $Here 'open-copilot.log'
$ChannelPath = Join-Path $Here 'channel.txt'
$UpdateBasePath = Join-Path $Here 'update-base.txt'
$VersionPath = Join-Path $Here 'version.txt'
$Edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path -LiteralPath $Edge)) {
  $Edge = 'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
}
$Profile = Join-Path $env:LOCALAPPDATA 'EdgeAutomation\Profile'
$Cdp = 'http://127.0.0.1:9222'
$Tim = 'https://tim.ey.com.cn/timesheet/current-timesheet'
$MutexName = 'Local\TIMCopilotWatcher'

function Write-Log([string]$text) {
  try {
    $line = ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text)
    Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
    if ((Get-Item -LiteralPath $LogPath).Length -gt 1048576) {
      Move-Item -LiteralPath $LogPath -Destination ($LogPath + '.old') -Force
    }
  } catch {}
}

function Show-Error([string]$text) {
  Write-Log ('错误：' + $text)
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($text, 'Timesheet Copilot', 'OK', 'Warning') | Out-Null
  } catch {}
}

function Test-Cdp {
  try {
    Invoke-RestMethod -Uri ($Cdp + '/json/version') -TimeoutSec 2 | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Get-TimPages {
  try {
    $pages = Invoke-RestMethod -Uri ($Cdp + '/json/list') -TimeoutSec 3
  } catch {
    return @()
  }
  return @($pages | Where-Object {
    $_.type -eq 'page' -and $_.url -like 'https://tim.ey.com.cn/*'
  })
}

function Test-PageFocus($page) {
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  try {
    $connect = $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None)
    if (-not $connect.Wait(2000)) { return $false }
    $reply = Invoke-Cdp $ws 1 'Runtime.evaluate' @{ expression = 'document.hasFocus()'; returnByValue = $true }
    return [bool]$reply.result.result.value
  } catch {
    return $false
  } finally {
    $ws.Dispose()
  }
}

function Get-PreferredPage($pages) {
  foreach ($p in @($pages)) {
    if (Test-PageFocus $p) { return $p }
  }
  if (@($pages).Count -gt 0) { return @($pages)[0] }
  return $null
}

function New-TimTab {
  $url = $Cdp + '/json/new?' + [Uri]::EscapeDataString($Tim)
  try {
    return Invoke-RestMethod -Uri $url -Method Put -TimeoutSec 5
  } catch {
    return $null
  }
}

function Send-Text([System.Net.WebSockets.ClientWebSocket]$socket, [string]$text) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
  $seg = New-Object 'System.ArraySegment[byte]' -ArgumentList @(, $bytes)
  $task = $socket.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [System.Threading.CancellationToken]::None)
  if (-not $task.Wait(20000)) { throw 'send timeout' }
}

function Receive-Text([System.Net.WebSockets.ClientWebSocket]$socket) {
  $buf = New-Object byte[] 2097152
  $sb = New-Object System.Text.StringBuilder
  do {
    $seg = New-Object 'System.ArraySegment[byte]' -ArgumentList @(, $buf)
    $task = $socket.ReceiveAsync($seg, [System.Threading.CancellationToken]::None)
    if (-not $task.Wait(20000)) { throw 'receive timeout' }
    $r = $task.Result
    if ($r.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { throw 'socket closed' }
    [void]$sb.Append([System.Text.Encoding]::UTF8.GetString($buf, 0, $r.Count))
  } while (-not $r.EndOfMessage)
  return $sb.ToString()
}

function Invoke-Cdp($socket, [int]$id, [string]$method, $params) {
  $payload = @{ id = $id; method = $method; params = $params } | ConvertTo-Json -Depth 8 -Compress
  Send-Text $socket $payload
  while ($true) {
    $msg = Receive-Text $socket
    $obj = $msg | ConvertFrom-Json
    if ($obj.id -eq $id) { return $obj }
  }
}

$StateExpr = @'
(() => {
  if (!/\/timesheet(\/|\?|$)/.test(location.pathname)) return { ready: false };
  if (!document.body || document.readyState === 'loading') return { ready: false };
  let rows = 0;
  let timesheetId = '';
  const app = document.querySelector('#app');
  if (app && app.__vue__) {
    let vm = null;
    const walk = v => {
      if (!v || vm) return;
      if (Array.isArray(v.$data && v.$data.tableData) && v.$data.timesheetId) vm = v;
      (v.$children || []).forEach(walk);
    };
    walk(app.__vue__);
    if (vm) {
      rows = vm.$data.tableData.length;
      timesheetId = vm.$data.timesheetId;
    }
  }
  let ask = '';
  try { ask = localStorage.getItem('bomCopilot.updateAsk') || ''; } catch (e) {}
  return {
    ready: true,
    rows: rows,
    timesheetId: timesheetId,
    panel: !!document.getElementById('bom-smart-fill-panel'),
    ask: ask,
    ver: String(window.__cpVersion || ''),
    href: location.href
  };
})()
'@

function Invoke-PageExpr($page, [string]$expression) {
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  try {
    $connect = $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None)
    if (-not $connect.Wait(3000)) { throw 'connect timeout' }
    Invoke-Cdp $ws 1 'Runtime.evaluate' @{ expression = $expression; returnByValue = $true } | Out-Null
  } finally {
    $ws.Dispose()
  }
}

function Get-PageState($page) {
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  try {
    $connect = $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None)
    if (-not $connect.Wait(3000)) { throw 'connect timeout' }
    $reply = Invoke-Cdp $ws 1 'Runtime.evaluate' @{ expression = $StateExpr; returnByValue = $true }
    return $reply.result.result.value
  } finally {
    $ws.Dispose()
  }
}

function Inject-Panel($page, [string]$prelude, [string]$bundle) {
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  try {
    $connect = $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None)
    if (-not $connect.Wait(3000)) { throw 'connect timeout' }
    $expression = $prelude + $bundle
    $reply = Invoke-Cdp $ws 1 'Runtime.evaluate' @{ expression = $expression; returnByValue = $true }
    if ($reply.exceptionDetails) {
      $detail = $reply.exceptionDetails.exception.description
      if (-not $detail) { $detail = $reply.exceptionDetails.text }
      throw ('inject failed: ' + $detail)
    }
    $verify = Invoke-Cdp $ws 2 'Runtime.evaluate' @{
      expression = "!!document.getElementById('bom-smart-fill-panel')";
      returnByValue = $true
    }
    if (-not $verify.result.result.value) { throw 'panel was not created' }
  } finally {
    $ws.Dispose()
  }
}

function Focus-Page($page) {
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  try {
    $connect = $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None)
    if ($connect.Wait(3000)) {
      Invoke-Cdp $ws 1 'Page.bringToFront' @{} | Out-Null
    }
  } catch {
  } finally {
    $ws.Dispose()
  }
}

function Get-InstalledVersion {
  try {
    if (Test-Path -LiteralPath $VersionPath) {
      return ([System.IO.File]::ReadAllText($VersionPath)).Trim()
    }
  } catch {}
  return ''
}

function ConvertTo-Version([string]$text) {
  $parts = @((($text -replace '^[vV]', '').Trim()).Split('.'))
  while ($parts.Count -lt 3) { $parts += '0' }
  try {
    return [version]($parts[0..2] -join '.')
  } catch {
    return [version]'0.0.0'
  }
}

function Get-TextSmart([string]$url, [int]$timeoutSec) {
  $resp = Invoke-WebRequest -Uri $url -TimeoutSec $timeoutSec -UseBasicParsing -Headers @{ 'User-Agent' = 'TIMCopilot' }
  $text = $resp.Content
  if ($url -like 'https://api.github.com/*contents/*') {
    $obj = $text | ConvertFrom-Json
    if ($obj.content) {
      return [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(($obj.content -replace '\s', '')))
    }
    throw 'contents api 没有返回 content'
  }
  return [string]$text
}

function Get-LatestInfo([string]$repo, [string]$ref) {
  $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $urls = @(
    "https://api.github.com/repos/$repo/contents/latest.json?ref=$ref&t=$stamp",
    "https://cdn.jsdelivr.net/gh/$repo@$ref/latest.json?t=$stamp",
    "https://raw.githubusercontent.com/$repo/$ref/latest.json?t=$stamp"
  )
  foreach ($url in $urls) {
    try {
      $info = Get-TextSmart $url 8 | ConvertFrom-Json
      if ($info.version -and $info.tag) { return $info }
    } catch {}
  }
  return $null
}

function Get-Manifest([string]$repo, [string]$tag, [string]$temp) {
  $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $urls = @(
    "https://cdn.jsdelivr.net/gh/$repo@$tag/manifest.json?t=$stamp",
    "https://api.github.com/repos/$repo/contents/manifest.json?ref=$tag&t=$stamp",
    "https://raw.githubusercontent.com/$repo/$tag/manifest.json?t=$stamp"
  )
  foreach ($url in $urls) {
    try {
      $manifest = Get-TextSmart $url 15 | ConvertFrom-Json
      if ($null -ne $manifest.files) { return $manifest }
    } catch {}
  }
  try {
    $zip = Join-Path $temp 'manifest-src.zip'
    Invoke-WebRequest -Uri "https://codeload.github.com/$repo/zip/refs/tags/$tag" -OutFile $zip -TimeoutSec 120 -UseBasicParsing -Headers @{ 'User-Agent' = 'TIMCopilot' }
    $dir = Join-Path $temp 'manifest-src'
    Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
    $found = Get-ChildItem -LiteralPath $dir -Recurse -Filter 'manifest.json' | Select-Object -First 1
    if ($found) { return (Get-Content -LiteralPath $found.FullName -Raw -Encoding UTF8 | ConvertFrom-Json) }
  } catch {}
  return $null
}

function Get-ManifestFileInfo($file) {
  $repoPath = [string]$file.repoPath
  if (-not $repoPath) { $repoPath = [string]$file.path }
  return @{
    repoPath = $repoPath
    path = [string]$file.path
    sha = ([string]$file.sha256).ToLowerInvariant()
  }
}

function Get-FileSha([string]$path) {
  return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Save-FileFromRepo([string]$repo, [string]$tag, [string]$repoPath, [string]$dest, [string]$sha) {
  $urls = @(
    "https://cdn.jsdelivr.net/gh/$repo@$tag/$repoPath",
    "https://raw.githubusercontent.com/$repo/$tag/$repoPath",
    "https://github.com/$repo/raw/$tag/$repoPath"
  )
  foreach ($url in $urls) {
    try {
      Invoke-WebRequest -Uri $url -OutFile $dest -TimeoutSec 90 -UseBasicParsing -Headers @{ 'User-Agent' = 'TIMCopilot' }
      if ((Get-FileSha $dest) -eq $sha) { return $true }
    } catch {}
  }
  return $false
}

function Save-FilesFromZip([string]$repo, [string]$tag, $files, [string]$temp) {
  $zip = Join-Path $temp 'repo-fallback.zip'
  Invoke-WebRequest -Uri "https://codeload.github.com/$repo/zip/refs/tags/$tag" -OutFile $zip -TimeoutSec 180 -UseBasicParsing -Headers @{ 'User-Agent' = 'TIMCopilot' }
  $dir = Join-Path $temp 'repo-fallback'
  Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
  $root = Get-ChildItem -LiteralPath $dir -Directory | Select-Object -First 1
  if (-not $root) { return $false }
  $resolved = @()
  foreach ($f in @($files)) {
    $meta = Get-ManifestFileInfo $f
    $src = Join-Path $root.FullName ($meta.repoPath -replace '/', '\')
    if (-not (Test-Path -LiteralPath $src)) { return $false }
    if ((Get-FileSha $src) -ne $meta.sha) { return $false }
    $resolved += ,(@{ src = $src; path = $meta.path })
  }
  foreach ($item in $resolved) {
    $destPath = Join-Path $Here ($item.path -replace '/', '\')
    $parent = Split-Path -Parent $destPath
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    Copy-Item -LiteralPath $item.src -Destination $destPath -Force
  }
  return $true
}

function Invoke-SelfUpdate([switch]$Force) {
  $script:LatestNotices = '[]'
  $script:LatestVersion = ''
  $script:UpdateChannel = 'prod'
  $script:UpdateResult = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); ok = $true; latest = ''; updated = $false; error = '' }
  if (-not (Test-Path -LiteralPath $UpdateBasePath)) {
    $script:UpdateResult.ok = $false
    $script:UpdateResult.error = '未配置更新源（update-base.txt）'
    return
  }
  $repo = ([System.IO.File]::ReadAllText($UpdateBasePath)).Trim()
  if ($repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
    Write-Log 'update-base.txt 应填 owner/repo'
    $script:UpdateResult.ok = $false
    $script:UpdateResult.error = 'update-base.txt 应填 owner/repo'
    return
  }
  try {
    if ((Test-Path -LiteralPath $ChannelPath) -and (([System.IO.File]::ReadAllText($ChannelPath)).Trim() -eq 'test')) {
      $script:UpdateChannel = 'test'
    }
  } catch {}
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $ref = 'main'
  if ($script:UpdateChannel -eq 'test') { $ref = 'test' }
  $info = $null
  try {
    $info = Get-LatestInfo $repo $ref
  } catch {
    Write-Log ('检查更新失败：' + $_.Exception.Message)
    $script:UpdateResult.ok = $false
    $script:UpdateResult.error = ('检查更新失败：' + $_.Exception.Message)
    $script:UpdateResult.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    return
  }
  if (-not $info) {
    $script:UpdateResult.ok = $false
    $script:UpdateResult.error = '检查更新失败：拿不到 latest.json'
    $script:UpdateResult.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    return
  }
  $noticeList = @($info.notices | Where-Object { $_ })
  if ($noticeList.Count -eq 1) {
    $script:LatestNotices = '[' + (ConvertTo-Json -InputObject ([string]$noticeList[0]) -Compress) + ']'
  } elseif ($noticeList.Count -gt 1) {
    $script:LatestNotices = ConvertTo-Json -InputObject ([string[]]$noticeList) -Compress
  }
  $script:LatestVersion = [string]$info.version
  $script:UpdateResult.latest = [string]$info.version
  $installed = ConvertTo-Version (Get-InstalledVersion)
  $latest = ConvertTo-Version ([string]$info.version)
  if ($latest -le $installed) {
    $script:UpdateResult.latest = (Get-InstalledVersion)
    if ($Force) { Write-Log ('手动检查更新：已是最新版本 ' + $installed) }
    $script:UpdateResult.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    return
  }
  Write-Log ("发现新版本 $($info.version)（当前 $installed，channel $($script:UpdateChannel)）")
  $temp = Join-Path $env:TEMP ('timcopilot-update-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $temp -Force | Out-Null
  $failed = $false
  try {
    $tag = [string]$info.tag
    $manifest = Get-Manifest $repo $tag $temp
    if (-not $manifest -and $info.files) { $manifest = $info }
    if (-not $manifest) { throw '拿不到 manifest.json（jsDelivr / GitHub API / codeload 都失败）' }
    $files = @($manifest.files)
    if ($files.Count -lt 1) { throw 'manifest.json 里没有 files' }
    $staged = 0
    $updated = 0
    $zipNeeded = @()
    foreach ($f in $files) {
      $meta = Get-ManifestFileInfo $f
      if (-not $meta.repoPath -or -not $meta.path -or -not $meta.sha) { throw 'manifest.json 的 files 缺字段' }
      $destPath = Join-Path $Here ($meta.path -replace '/', '\')
      if ((Test-Path -LiteralPath $destPath) -and ((Get-FileSha $destPath) -eq $meta.sha)) { continue }
      $candidate = Join-Path $temp ('file-' + $staged)
      $staged += 1
      if (Save-FileFromRepo $repo $tag $meta.repoPath $candidate $meta.sha) {
        $parent = Split-Path -Parent $destPath
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -LiteralPath $candidate -Destination $destPath -Force
        $updated += 1
      } else {
        $zipNeeded += ,$f
      }
    }
    if ($zipNeeded.Count -gt 0) {
      Write-Log ('逐文件下载失败 ' + $zipNeeded.Count + ' 个，改用 codeload 整包')
      if (-not (Save-FilesFromZip $repo $tag $zipNeeded $temp)) { throw '文件下载失败，整包兜底也失败' }
      $updated += $zipNeeded.Count
    }
    $finalVersion = [string]$manifest.version
    if (-not $finalVersion) { $finalVersion = [string]$info.version }
    [System.IO.File]::WriteAllText($VersionPath, $finalVersion, (New-Object System.Text.UTF8Encoding $false))
    $script:UpdateResult.latest = $finalVersion
    if ($updated -gt 0) {
      $script:UpdateResult.updated = $true
      Write-Log ("已更新到 $finalVersion（$updated 个文件）")
    } else {
      Write-Log ("版本标记已更新到 $finalVersion")
    }
  } catch {
    $failed = $true
    $script:UpdateResult.ok = $false
    $script:UpdateResult.error = ('更新失败：' + $_.Exception.Message)
    Write-Log ('更新失败：' + $_.Exception.Message)
  } finally {
    try { Remove-Item -LiteralPath $temp -Recurse -Force } catch {}
  }
  if ($failed -and $info.force) {
    Write-Log '强制更新未完成；面板会提示用户关闭 TIM 窗口后重开'
  }
  $script:UpdateResult.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
}

function New-Prelude {
  $notices = $script:LatestNotices
  if (-not $notices) { $notices = '[]' }
  $latestJson = '""'
  if ($script:LatestVersion) {
    $latestJson = ConvertTo-Json -InputObject ([string]$script:LatestVersion) -Compress
  }
  $verJson = '""'
  try {
    $installed = Get-InstalledVersion
    if ($installed) { $verJson = ConvertTo-Json -InputObject ([string]$installed) -Compress }
  } catch {}
  return "window.__cpNotices=$notices;window.__cpUpdate={latest:$latestJson,channel:'$($script:UpdateChannel)'};window.__cpVersion=$verJson;"
}

$mutex = [System.Threading.Mutex]::new($false, $MutexName)
$owned = $false
try { $owned = $mutex.WaitOne(0) } catch { $owned = $false }

if (-not $owned) {
  Write-Log '已在常驻，切换窗口'
  try {
    if (Test-Cdp) {
      $pages = Get-TimPages
      if (@($pages).Count -gt 0) {
        Focus-Page (Get-PreferredPage $pages)
      } else {
        $created = New-TimTab
        if ($created) { Focus-Page $created }
      }
    }
  } catch {}
  exit 0
}

try {
  Write-Log '启动（常驻）'
  if (-not (Test-Path -LiteralPath $BundlePath)) {
    throw ('panel bundle not found: ' + $BundlePath)
  }
  Invoke-SelfUpdate
  $prelude = New-Prelude

  if (-not (Test-Cdp)) {
    Write-Log '打开 Edge'
    $edgeArgs = '--user-data-dir="' + $Profile + '" --remote-debugging-port=9222 --no-first-run --no-default-browser-check "' + $Tim + '"'
    Start-Process -FilePath $Edge -ArgumentList $edgeArgs | Out-Null
    $up = $false
    for ($i = 0; $i -lt 80; $i++) {
      Start-Sleep -Milliseconds 500
      if (Test-Cdp) { $up = $true; break }
    }
    if (-not $up) {
      throw 'Copilot 窗口已在运行但没有调试端口。请关闭该 Copilot 窗口（不要关主 Edge），再双击桌面快捷方式。'
    }
  }

  $page = $null
  $deadline = (Get-Date).AddSeconds(100)
  $lastError = ''
  while ((Get-Date) -lt $deadline) {
    $pages = Get-TimPages
    if (@($pages).Count -eq 0) {
      $created = New-TimTab
      if ($created) { $page = $created }
      else { Start-Sleep -Milliseconds 800; continue }
    } else {
      $page = Get-PreferredPage $pages
    }
    if (-not $page) { Start-Sleep -Milliseconds 800; continue }
    try {
      $state = Get-PageState $page
      if ($state -and $state.ready) { break }
    } catch {
      $lastError = $_.Exception.Message
      $page = $null
    }
    Start-Sleep -Milliseconds 800
  }
  if (-not $page) {
    if ($lastError) {
      throw ('TIM 页面未就绪（' + $lastError + '）。首次使用请先完成 EY 登录，然后再双击桌面快捷方式。')
    }
    throw 'TIM 页面未就绪。首次使用请先完成 EY 登录，然后再双击桌面快捷方式。'
  }

  Focus-Page $page
  $bundleText = [System.IO.File]::ReadAllText($BundlePath)
  $bundleStamp = (Get-Item -LiteralPath $BundlePath).LastWriteTimeUtc
  $loopTick = 0
  $updateBusy = $false
  while (Test-Cdp) {
    $loopTick += 1
    if ($loopTick % 120 -eq 0) {
      try {
        Invoke-SelfUpdate
        $prelude = New-Prelude
      } catch {
        Write-Log ('定时检查更新失败：' + $_.Exception.Message)
      }
    }
    $stamp = (Get-Item -LiteralPath $BundlePath).LastWriteTimeUtc
    $reload = $stamp -gt $bundleStamp
    $installedVer = (Get-InstalledVersion) -replace '^[vV]', ''
    if ($reload) {
      $bundleText = [System.IO.File]::ReadAllText($BundlePath)
      Write-Log '检测到新面板文件，重新注入'
    }
    $pages = Get-TimPages
    foreach ($p in @($pages)) {
      try {
        $state = Get-PageState $p
        if (-not ($state -and $state.ready)) { continue }
        if ($state.ask -and -not $updateBusy) {
          $updateBusy = $true
          try {
            Invoke-PageExpr $p "try{localStorage.removeItem('bomCopilot.updateAsk')}catch(e){}"
            Write-Log '面板请求检查更新'
            Invoke-SelfUpdate -Force
            $result = $script:UpdateResult
            if (-not $result) {
              $result = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); ok = $false; latest = ''; updated = $false; error = '后台未返回结果' }
            }
            $payload = ($result | ConvertTo-Json -Compress)
            $expr = "try{localStorage.setItem('bomCopilot.updateResult'," + (ConvertTo-Json -InputObject $payload -Compress) + ")}catch(e){}"
            Invoke-PageExpr $p $expr
            $newStamp = (Get-Item -LiteralPath $BundlePath).LastWriteTimeUtc
            if ($newStamp -gt $bundleStamp) {
              $bundleText = [System.IO.File]::ReadAllText($BundlePath)
              $bundleStamp = $newStamp
              $stamp = $newStamp
              $prelude = New-Prelude
              Write-Log '检查更新后重新载入面板'
              Inject-Panel $p $prelude $bundleText
              Write-Log ('注入面板 ' + $p.url)
              $updateBusy = $false
              continue
            }
          } catch {
            Write-Log ('检查更新失败：' + $_.Exception.Message)
          } finally {
            $updateBusy = $false
          }
        }
        $stateVer = ([string]$state.ver) -replace '^[vV]', ''
        if (-not $state.panel -or $reload -or ($installedVer -and $stateVer -ne $installedVer)) {
          if ($state.panel -and -not $reload) {
            $prelude = New-Prelude
            Write-Log '面板版本较旧，重新注入'
          }
          Inject-Panel $p $prelude $bundleText
          Write-Log ('注入面板 ' + $p.url)
        }
      } catch {
        Write-Log ('注入失败：' + $_.Exception.Message)
      }
    }
    if ($reload) { $bundleStamp = $stamp }
    Start-Sleep -Milliseconds 800
  }
  Write-Log '浏览器已关闭，常驻结束'
} catch {
  Show-Error $_.Exception.Message
} finally {
  try { $mutex.ReleaseMutex() } catch {}
  $mutex.Dispose()
}
