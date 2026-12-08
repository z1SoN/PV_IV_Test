param([string]$PortName = 'COM8', [int]$Seconds = 5)
$ErrorActionPreference = 'Stop'
if ($Seconds -lt 2 -or $Seconds -gt 30) { throw 'Seconds must be 2..30' }
$out = Join-Path (Split-Path $PSScriptRoot -Parent) 'build/speed-test'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$lines = [System.Collections.Generic.List[string]]::new()
$results = [System.Collections.Generic.List[object]]::new()
$port = [System.IO.Ports.SerialPort]::new($PortName, 115200)
$port.ReadTimeout = 2000; $port.WriteTimeout = 2000
$port.ReadBufferSize = 65536; $port.DtrEnable = $true; $port.RtsEnable = $true
function Read-Fields {
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  while ([DateTime]::UtcNow -lt $deadline) {
    try { $line = $port.ReadLine().Trim() } catch [TimeoutException] { continue }
    $lines.Add($line)
    return ,($line.Split(','))
  }
  throw 'USB telemetry timeout'
}
try {
  $port.Open()
  $id = 500
  foreach ($case in @(
    @{ Name='single-ended-1'; Mux=@(4,8,8,8) },
    @{ Name='differential-1'; Mux=@(0,8,8,8) },
    @{ Name='differential-2'; Mux=@(0,3,8,8) },
    @{ Name='single-ended-4'; Mux=@(4,5,6,7) },
    @{ Name='differential-4'; Mux=@(0,1,2,3) }
  )) {
    $id++; $port.Write("CFG,$id,$($case.Mux -join ',')`n")
    do { $f = Read-Fields } while ($f[0] -ne 'ACK' -or [int]$f[1] -ne $id)
    if ($f[2] -ne 'OK') { throw "Configuration rejected: $f" }
    $revision = $f[3]
    $first = $null; $last = $null; $count = 0; $errors = 0
    $mask = 0; $enabled = 0
    for ($ch = 0; $ch -lt 4; $ch++) { if ($case.Mux[$ch] -ne 8) { $mask = $mask -bor (1 -shl $ch); $enabled++ } }
    do {
      $f = Read-Fields
      if ($f[0] -ne 'ADS1115' -or $f[1] -ne '2' -or $f[15] -ne $revision) { continue }
      if ($f.Count -ne 20 -or ($f[16..19] -join ',') -ne ($case.Mux -join ',')) { throw 'Incorrect configuration metadata' }
      if (-not $first) { $first = $f }
      $last = $f; $count++
      if ($f[4] -ne '0' -or [int]$f[5] -ne $mask) { $errors++ }
      $elapsed = [long]$last[3] - [long]$first[3]
    } while (-not $first -or $elapsed -lt $Seconds * 1000)
    $scans = [long]$last[2] - [long]$first[2]
    $rate = $scans * 1000.0 / $elapsed
    $missing = $scans - ($count - 1)
    $skipped = [long]$last[14] - [long]$first[14]
    $result = [pscustomobject]@{
      Name=$case.Name; Mux=$case.Mux; DurationMs=$elapsed; ReceivedFrames=$count
      PerInputSps=[Math]::Round($rate,2); TotalConversionsSps=[Math]::Round($rate*$enabled,2)
      MissingFrames=$missing; UsbSkippedDelta=$skipped; ErrorFrames=$errors
      FirstFrame=($first -join ','); LastFrame=($last -join ',')
    }
    $results.Add($result)
    Write-Output "$($case.Name): $($result.PerInputSps) samples/s/input, $($result.TotalConversionsSps) total, missing=$missing, USB skipped=$skipped, errors=$errors"
    if ($errors -ne 0 -or $missing -ne 0 -or $skipped -ne 0) { throw 'Measurement/USB integrity check failed' }
  }
} finally {
  if ($port.IsOpen) {
    try {
      $port.Write("CFG,999,4,5,6,7`n")
      do { $f=Read-Fields } while ($f[0] -ne 'ACK' -or $f[1] -ne '999')
      if ($f[2] -ne 'OK') { throw 'Default config rejected' }
    } catch { Write-Warning "Default restoration not confirmed: $_" }
    $port.Close()
  }
  $port.Dispose()
  $lines | Set-Content -LiteralPath (Join-Path $out 'rate-frames.txt') -Encoding utf8
  $results | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $out 'rates.json') -Encoding utf8
}
