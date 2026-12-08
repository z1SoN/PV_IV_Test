param([string]$Compiler = 'C:/msys64/mingw64/bin/gcc.exe')
$ErrorActionPreference = 'Stop'
$projectPath = Split-Path -Parent $PSScriptRoot
$outputPath = Join-Path $projectPath 'build/driver-tests'
New-Item -ItemType Directory -Force -Path $outputPath | Out-Null
$originalPath = $env:PATH
$compilerDirectory = Split-Path -Parent (Get-Command $Compiler -ErrorAction Stop).Source
$env:PATH = "$compilerDirectory;$env:PATH"
Push-Location $projectPath
try {
    $commonArgs = @('-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O2', '-ICore/Inc')
    & $Compiler @commonArgs Core/Src/ads1115.c tests/test_ads1115.c -o "$outputPath/test_ads1115.exe"
    if ($LASTEXITCODE -ne 0) { throw 'Portable driver compilation failed' }
    & "$outputPath/test_ads1115.exe"
    if ($LASTEXITCODE -ne 0) { throw 'Portable driver tests failed' }
    & $Compiler @commonArgs -Itests/stm32_stub Core/Src/ads1115_stm32.c tests/test_ads1115_stm32.c -o "$outputPath/test_ads1115_stm32.exe"
    if ($LASTEXITCODE -ne 0) { throw 'STM32 port test compilation failed' }
    & "$outputPath/test_ads1115_stm32.exe"
    if ($LASTEXITCODE -ne 0) { throw 'STM32 port tests failed' }
    & $Compiler @commonArgs Core/Src/dac8560.c tests/test_dac8560.c -o "$outputPath/test_dac8560.exe"
    if ($LASTEXITCODE -ne 0) { throw 'DAC8560 core compilation failed' }
    & "$outputPath/test_dac8560.exe"
    if ($LASTEXITCODE -ne 0) { throw 'DAC8560 core tests failed' }
    & $Compiler @commonArgs -Itests/stm32_stub Core/Src/dac8560_stm32.c tests/test_dac8560_stm32.c -o "$outputPath/test_dac8560_stm32.exe"
    if ($LASTEXITCODE -ne 0) { throw 'DAC8560 port compilation failed' }
    & "$outputPath/test_dac8560_stm32.exe"
    if ($LASTEXITCODE -ne 0) { throw 'DAC8560 port tests failed' }
} finally {
    $env:PATH = $originalPath
    Pop-Location
}
