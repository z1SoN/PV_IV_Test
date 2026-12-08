param([string]$Compiler)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

if (-not $Compiler) {
    $found = Get-Command arm-none-eabi-gcc.exe -ErrorAction SilentlyContinue
    if ($found) {
        $Compiler = $found.Source
    } else {
        $plugins = 'C:\ST\STM32CubeIDE_1.19.0\STM32CubeIDE\plugins'
        $matches = @(Get-ChildItem -Path "$plugins\com.st.stm32cube.ide.mcu.externaltools.gnu-tools-for-stm32.*\tools\bin\arm-none-eabi-gcc.exe" -ErrorAction SilentlyContinue)
        if ($matches.Count -gt 0) { $Compiler = $matches[0].FullName }
    }
}
if (-not $Compiler -or -not (Test-Path -LiteralPath $Compiler)) {
    throw 'ARM GCC not found. Pass -Compiler with the full arm-none-eabi-gcc.exe path.'
}

Push-Location $projectRoot
try {
    $outputDir = Join-Path $projectRoot 'build\verify'
    New-Item -ItemType Directory -Force -Path $outputDir | Out-Null
    [xml]$iar = Get-Content -LiteralPath 'EWARM\ADS1115_TestProject.ewp' -Raw
    $sources = @($iar.SelectNodes('//file/name') | ForEach-Object {
        $_.InnerText.Replace('$PROJ_DIR$/', 'EWARM/')
    } | Where-Object { $_ -like '*.c' })
    if ($sources.Count -eq 0) { throw 'No C sources found in the IAR project.' }

    $commonArgs = @(
        '-mcpu=cortex-m4', '-mthumb', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard',
        '-std=c99', '-O0', '-g3', '-Wall', '-Wextra', '-Werror',
        '-DUSE_HAL_DRIVER', '-DSTM32F411xE', '-ICore/Inc',
        '-IDrivers/STM32F4xx_HAL_Driver/Inc',
        '-IDrivers/STM32F4xx_HAL_Driver/Inc/Legacy',
        '-IDrivers/CMSIS/Device/ST/STM32F4xx/Include', '-IDrivers/CMSIS/Include',
        '-IUSB_DEVICE/App', '-IUSB_DEVICE/Target',
        '-IMiddlewares/ST/STM32_USB_Device_Library/Core/Inc',
        '-IMiddlewares/ST/STM32_USB_Device_Library/Class/CustomHID/Inc'
    )
    $objects = @()
    foreach ($source in $sources) {
        if (-not (Test-Path -LiteralPath $source)) { throw "Missing source: $source" }
        $sourceArgs = @()
        # ST's unmodified flash driver has unused bank arguments on F411.
        # Keep strict warnings for application files and suppress only this
        # warning category for vendor HAL sources.
        if ($source -like '*/Drivers/*' -or $source -like '*/Middlewares/*' -or $source -like '*/USB_DEVICE/*') {
            $sourceArgs += '-Wno-unused-parameter'
        }
        $object = Join-Path $outputDir ([IO.Path]::GetFileNameWithoutExtension($source) + '.o')
        & $Compiler @commonArgs @sourceArgs -c $source -o $object
        if ($LASTEXITCODE -ne 0) { throw "Compilation failed: $source" }
        $objects += $object
    }
    # Combine all translation units to catch duplicate strong handlers/globals.
    & $Compiler -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -r @objects -o (Join-Path $outputDir 'application-combined.o')
    if ($LASTEXITCODE -ne 0) { throw 'Relocatable link check failed.' }
    Write-Output "PASS: compiled all $($sources.Count) C sources for Cortex-M4."
    Write-Output 'PASS: combined-object link has no duplicate strong symbols.'
    Write-Output 'IAR final linking, flashing, hardware I2C and USB enumeration are not verified.'
} finally {
    Pop-Location
}
