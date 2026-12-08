param([string]$PortName = 'COM8', [string]$OutputDirectory = 'build/channel-config')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root $OutputDirectory
New-Item -ItemType Directory -Path $out -Force | Out-Null
$log = [System.Collections.Generic.List[string]]::new()
$port = [System.IO.Ports.SerialPort]::new($PortName, 115200)
$port.ReadTimeout = 1500
$port.WriteTimeout = 1500
$port.DtrEnable = $true
$port.RtsEnable = $true
$script:commandId = 100
$script:lastRevision = 0
function Read-Until([string]$Prefix) {
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  while ([DateTime]::UtcNow -lt $deadline) {
    try { $line = $port.ReadLine().Trim() } catch [TimeoutException] { continue }
    $log.Add($line)
    if ($line.StartsWith($Prefix)) { return ,($line.Split(',')) }
  }
  throw "Timeout waiting for $Prefix"
}
function Send-Config([int[]]$Mux) {
  $script:commandId++
  $port.Write("CFG,$script:commandId,$($Mux -join ',')`n")
  $ack = Read-Until "ACK,$script:commandId,"
  if ($ack[2] -ne 'OK' -or ($ack[4..7] -join ',') -ne ($Mux -join ',')) { throw "Wrong ACK: $ack" }
  $script:lastRevision = [int]$ack[3]
  # A USB batch may still contain scans from before the ACK. Check metadata,
  # never reinterpret those scans using the just-applied configuration.
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  do {
    $frame = Read-Until 'ADS1115,2,'
    if ([DateTime]::UtcNow -gt $deadline) { throw 'No scan for acknowledged configuration' }
  } while ([int]$frame[15] -ne $script:lastRevision)
  $mask = 0
  for ($ch = 0; $ch -lt 4; $ch++) {
    if ($Mux[$ch] -ne 8) {
      $mask = $mask -bor (1 -shl $ch)
      if ([int]$frame[10 + $ch] -ne ([int]$frame[6 + $ch] * 125)) { throw 'ADC scaling mismatch' }
    }
  }
  if ($frame.Count -ne 20 -or $frame[4] -ne '0' -or [int]$frame[5] -ne $mask -or [int]$frame[15] -ne $script:lastRevision -or ($frame[16..19] -join ',') -ne ($Mux -join ',')) { throw "Invalid scan for MUX $Mux : $frame" }
}
try {
  $port.Open()
  $initial = Read-Until 'ADS1115,2,'
  $port.Write("GET,99`n")
  $ack = Read-Until 'ACK,99,'
  if ($ack[2] -ne 'OK') { throw 'GET failed' }
  for ($mux = 0; $mux -lt 8; $mux++) { Send-Config @($mux,8,8,8) }
  Send-Config @(0,1,2,3)
  Send-Config @(8,2,8,7)
  $revision = $script:lastRevision
  foreach ($case in @(@('CFG,201,8,8,8,8','201','ERR_ALL_OFF'), @('CFG,202,9,5,6,7','202','ERR_RANGE'), @('CFG,203,0,1','203','ERR_FORMAT'))) {
    $port.Write($case[0] + "`n")
    $ack = Read-Until "ACK,$($case[1]),"
    if ($ack[2] -ne $case[2] -or [int]$ack[3] -ne $revision -or ($ack[4..7] -join ',') -ne '8,2,8,7') { throw "Invalid command changed config: $ack" }
  }
  # A command split across scan boundaries must not apply until newline.
  $port.Write('CFG,204,4,')
  Start-Sleep -Milliseconds 240
  $port.Write("8,8,8`n")
  $ack = Read-Until 'ACK,204,'
  if ($ack[2] -ne 'OK' -or ($ack[4..7] -join ',') -ne '4,8,8,8') { throw 'Fragmented command failed' }
  # Two commands in one OUT stream must each receive their own reply.
  $port.Write("GET,205`nGET,206`n")
  if ((Read-Until 'ACK,205,')[2] -ne 'OK' -or (Read-Until 'ACK,206,')[2] -ne 'OK') { throw 'Joined commands failed' }
  Send-Config @(4,5,6,7)
  Write-Output 'PASS: all 8 native MUX values, differential scan, disabled slots, validation, fragmented and joined commands; default restored.'
} finally {
  if ($port.IsOpen) {
    try {
      $port.Write("CFG,999,4,5,6,7`n")
      $null = Read-Until 'ACK,999,'
    } catch { Write-Warning "Could not confirm default restoration: $_" }
    $port.Close()
  }
  $port.Dispose()
  $log | Set-Content -LiteralPath (Join-Path $out 'serial-test.txt') -Encoding utf8
}
