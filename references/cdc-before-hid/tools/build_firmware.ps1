param([string]$Compiler)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $Compiler) {
    $found = Get-Command arm-none-eabi-gcc.exe -ErrorAction SilentlyContinue
    if ($found) { $Compiler = $found.Source }
    else {
        $plugins = 'C:\ST\STM32CubeIDE_1.19.0\STM32CubeIDE\plugins'
        $matches = @(Get-ChildItem -Path "$plugins\com.st.stm32cube.ide.mcu.externaltools.gnu-tools-for-stm32.*\tools\bin\arm-none-eabi-gcc.exe" -ErrorAction SilentlyContinue)
        if ($matches.Count -gt 0) { $Compiler = $matches[0].FullName }
    }
}
if (-not $Compiler -or -not (Test-Path -LiteralPath $Compiler)) { throw 'Pass -Compiler with the ARM GCC executable path.' }
$toolBin = Split-Path -Parent $Compiler
Push-Location $projectRoot
try {
    $outputDir = Join-Path $projectRoot 'build\firmware'
    New-Item -ItemType Directory -Force -Path $outputDir | Out-Null
    [xml]$iar = Get-Content -LiteralPath 'EWARM\ADS1115_TestProject.ewp' -Raw
    $sources = @($iar.SelectNodes('//file/name') | ForEach-Object { $_.InnerText.Replace('$PROJ_DIR$/', 'EWARM/') } | Where-Object { $_ -like '*.c' })
    if ($sources.Count -eq 0) { throw 'No application C sources found.' }
    $sources += 'tools/gcc/runtime.c'
    $cpuArgs = @('-mcpu=cortex-m4', '-mthumb', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard')
    $cArgs = @('-std=c99', '-Og', '-g3', '-ffunction-sections', '-fdata-sections',
        '-Wall', '-Wextra', '-Werror', '-DUSE_HAL_DRIVER', '-DSTM32F407xx',
        '-ICore/Inc', '-IDrivers/STM32F4xx_HAL_Driver/Inc', '-IDrivers/STM32F4xx_HAL_Driver/Inc/Legacy',
        '-IDrivers/CMSIS/Device/ST/STM32F4xx/Include', '-IDrivers/CMSIS/Include',
        '-IUSB_DEVICE/App', '-IUSB_DEVICE/Target',
        '-IMiddlewares/ST/STM32_USB_Device_Library/Core/Inc', '-IMiddlewares/ST/STM32_USB_Device_Library/Class/CDC/Inc')
    $objects = @()
    foreach ($source in $sources) {
        $object = Join-Path $outputDir ([IO.Path]::GetFileNameWithoutExtension($source) + '.o')
        $vendorArgs = @()
        if ($source -like '*/Drivers/*' -or $source -like '*/Middlewares/*' -or $source -like '*/USB_DEVICE/*') { $vendorArgs += '-Wno-unused-parameter' }
        & $Compiler @cpuArgs @cArgs @vendorArgs -c $source -o $object
        if ($LASTEXITCODE -ne 0) { throw "Compilation failed: $source" }
        $objects += $object
    }
    $startup = Join-Path $outputDir 'startup_stm32f407xx.o'
    & $Compiler @cpuArgs -g3 -x assembler-with-cpp -c 'tools/gcc/startup_stm32f407xx.s' -o $startup
    if ($LASTEXITCODE -ne 0) { throw 'Startup assembly failed.' }
    $objects += $startup
    $elf = Join-Path $outputDir 'ADS1115_TestProject.elf'
    $map = Join-Path $outputDir 'ADS1115_TestProject.map'
    & $Compiler @cpuArgs -nostartfiles --specs=nano.specs --specs=nosys.specs -T tools/gcc/STM32F407VG_FLASH.ld @objects '-Wl,--gc-sections' '-Wl,--print-memory-usage' "-Wl,-Map=$map" '-Wl,--start-group' -lc -lm -lnosys '-Wl,--end-group' -o $elf
    if ($LASTEXITCODE -ne 0) { throw 'Firmware link failed.' }
    & (Join-Path $toolBin 'arm-none-eabi-objcopy.exe') -O ihex $elf (Join-Path $outputDir 'ADS1115_TestProject.hex')
    if ($LASTEXITCODE -ne 0) { throw 'HEX generation failed.' }
    & (Join-Path $toolBin 'arm-none-eabi-objcopy.exe') -O binary $elf (Join-Path $outputDir 'ADS1115_TestProject.bin')
    if ($LASTEXITCODE -ne 0) { throw 'BIN generation failed.' }
    & (Join-Path $toolBin 'arm-none-eabi-size.exe') $elf
    if ($LASTEXITCODE -ne 0) { throw 'Size check failed.' }
    Write-Output "Firmware ready: $elf"
} finally { Pop-Location }
