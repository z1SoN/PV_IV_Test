param([string]$Compiler = 'C:/msys64/mingw64/bin/gcc.exe')
$ErrorActionPreference = 'Stop'
$projectPath = Split-Path -Parent $PSScriptRoot
$outputPath = Join-Path $projectPath 'build/hid-tests'
New-Item -ItemType Directory -Force -Path $outputPath | Out-Null
$originalPath = $env:PATH
$env:PATH = "$(Split-Path -Parent $Compiler);$env:PATH"
Push-Location $projectPath
try {
    $common = @('-std=c11', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter', '-O2',
        '-Itests/hid_stub', '-ICore/Inc', '-IUSB_DEVICE/App',
        '-IMiddlewares/ST/STM32_USB_Device_Library/Core/Inc',
        '-IMiddlewares/ST/STM32_USB_Device_Library/Class/CustomHID/Inc')
    & $Compiler @common Core/Src/dac8560.c Core/Src/waveform.c Core/Src/hid_protocol.c Core/Src/measurement_control.c Core/Src/usb_telemetry.c USB_DEVICE/App/usbd_customhid_if.c Middlewares/ST/STM32_USB_Device_Library/Class/CustomHID/Src/usbd_customhid.c tests/test_usb_hid.c -o "$outputPath/test_usb_hid.exe"
    if ($LASTEXITCODE -ne 0) { throw 'HID software test compilation failed' }
    & "$outputPath/test_usb_hid.exe" "$outputPath/golden-report.bin"
    if ($LASTEXITCODE -ne 0) { throw 'HID software tests failed' }
} finally { $env:PATH = $originalPath; Pop-Location }
