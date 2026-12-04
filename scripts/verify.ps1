# 一键验证：改完代码跑这个，全绿才算完
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\verify.ps1          # 离线门禁（默认，约 10s）
#   powershell -ExecutionPolicy Bypass -File scripts\verify.ps1 -Full    # 附加需要起服务的测试
#
# 退出码：0 = 全绿；非 0 = 有失败项

param([switch]$Full)

$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$steps = @(
    @{ Name = "后端 · 守护层 guard";        Dir = ".";   Cmd = "python tests\guard_check.py" },
    @{ Name = "后端 · Provider 解析";       Dir = ".";   Cmd = "python tests\provider_check.py" },
    @{ Name = "后端 · 分步编排 pipeline";   Dir = ".";   Cmd = "python tests\pipeline_check.py" },
    @{ Name = "后端 · 修订层 revision";     Dir = ".";   Cmd = "python tests\revision_check.py" },
    @{ Name = "后端 · 能力协商 caps";       Dir = ".";   Cmd = "python tests\capabilities_check.py" },
    @{ Name = "后端 · 假模型 mock";         Dir = ".";   Cmd = "python tests\mock_check.py" },
    @{ Name = "后端 · 流式事件 stream";     Dir = ".";   Cmd = "python tests\stream_check.py" },
    @{ Name = "前端 · 界面一致性 ui_check";  Dir = ".";   Cmd = "python tests\ui_check.py" },
    @{ Name = "前端 · 类型检查 vue-tsc";    Dir = "web"; Cmd = "npm run typecheck" },
    @{ Name = "前端 · 单测 vitest";         Dir = "web"; Cmd = "npm test" }
)

if ($Full) {
    $steps += @{ Name = "后端 · 接口契约 http (需起服务)"; Dir = "."; Cmd = "python tests\http_check.py" }
    $steps += @{ Name = "前端 · 真浏览器 CDP (需起服务)";  Dir = "."; Cmd = "node tests\browser_check.mjs" }
}

$tmp = Join-Path $env:TEMP "xiyue_verify"
if (-not (Test-Path $tmp)) { New-Item -ItemType Directory -Path $tmp -Force | Out-Null }

$failed = @()
$i = 0

Write-Host ""
Write-Host "===== OFD 阅读器 · 验证门禁 =====" -ForegroundColor Cyan
Write-Host ("工作目录: " + $Root)
Write-Host ""

foreach ($s in $steps) {
    $i++
    $log = Join-Path $tmp ("step_{0}.log" -f $i)
    $work = $s.Dir
    Push-Location (Join-Path $Root $work)
    cmd /c ("{0} > `"{1}`" 2>&1" -f $s.Cmd, $log) | Out-Null
    $code = $LASTEXITCODE
    Pop-Location

    if ($code -eq 0) {
        Write-Host ("  [PASS] {0}" -f $s.Name) -ForegroundColor Green
    } else {
        Write-Host ("  [FAIL] {0}  (exit={1})" -f $s.Name, $code) -ForegroundColor Red
        $failed += @{ Name = $s.Name; Log = $log }
    }
}

Write-Host ""
if ($failed.Count -eq 0) {
    Write-Host ("全部通过（{0} 项）" -f $steps.Count) -ForegroundColor Green
    exit 0
}

Write-Host ("失败 {0} / {1} 项，日志尾部：" -f $failed.Count, $steps.Count) -ForegroundColor Red
foreach ($f in $failed) {
    Write-Host ""
    Write-Host ("--- " + $f.Name + " ---") -ForegroundColor Yellow
    Get-Content $f.Log -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -Last 20
}
exit 1
