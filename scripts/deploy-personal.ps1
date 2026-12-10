[CmdletBinding()]
param(
    [string]$KeyPath = $env:STARLORE_DEPLOY_KEY,
    [string]$HostAddr = $env:STARLORE_DEPLOY_HOST,
    [string]$RemoteRoot = $env:STARLORE_DEPLOY_ROOT,
    [string]$SiteUrl = $env:STARLORE_DEPLOY_URL,
    [switch]$SkipBuild,
    [switch]$SkipDownloads,
    [switch]$KeepRpDist
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

# 支持从本地未追踪的 scripts/.env.deploy.local 读取部署配置
$localEnvFile = Join-Path $PSScriptRoot ".env.deploy.local"
if (Test-Path $localEnvFile) {
    Get-Content $localEnvFile -Encoding UTF8 | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -gt 0) {
            $k = $line.Substring(0, $idx).Trim()
            $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
            if ($k -eq "STARLORE_DEPLOY_KEY" -and -not $KeyPath) { $KeyPath = $v }
            elseif ($k -eq "STARLORE_DEPLOY_HOST" -and -not $HostAddr) { $HostAddr = $v }
            elseif ($k -eq "STARLORE_DEPLOY_ROOT" -and -not $RemoteRoot) { $RemoteRoot = $v }
            elseif ($k -eq "STARLORE_DEPLOY_URL" -and -not $SiteUrl) { $SiteUrl = $v }
        }
    }
}

if (-not $RemoteRoot) { $RemoteRoot = "/var/www/starlore" }
if (-not $KeyPath -or -not $HostAddr) {
    throw "缺少部署配置：请传入 -KeyPath / -HostAddr，或设置环境变量 STARLORE_DEPLOY_KEY / STARLORE_DEPLOY_HOST，或在 scripts/.env.deploy.local 中配置。"
}
if (-not $SiteUrl) {
    $hostOnly = ($HostAddr -split "@")[-1]
    $SiteUrl = "http://$hostOnly/rp/"
}

$tmpTgz = Join-Path $env:TEMP ("rp-dist-" + [guid]::NewGuid().ToString("N") + ".tar.gz")

try {
    if (-not (Test-Path $KeyPath)) {
        throw "SSH 密钥不存在: $KeyPath"
    }

    if (-not $SkipBuild) {
        Write-Host "[1/4] 构建 /rp/ 子路径 Web 产物 (VITE_BASE=rp)..." -ForegroundColor Cyan
        $env:VITE_BASE = "rp"
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build 失败 ($LASTEXITCODE)" }
    } else {
        Write-Host "[1/4] 跳过构建，使用现有 dist/" -ForegroundColor Yellow
    }

    $indexHtml = Get-Content (Join-Path $RepoRoot "dist\index.html") -Raw -Encoding UTF8
    if ($indexHtml -notmatch '/rp/assets/') {
        throw "dist/index.html 未包含 /rp/assets/，请勿带 -SkipBuild 或先用 VITE_BASE=rp 构建"
    }

    Write-Host "[2/4] 打包并上传 Web 产物至 ${HostAddr}:${RemoteRoot}/ ..." -ForegroundColor Cyan
    tar -C (Join-Path $RepoRoot "dist") -czf $tmpTgz .
    if ($LASTEXITCODE -ne 0) { throw "tar 打包失败 ($LASTEXITCODE)" }

    scp -i $KeyPath -o BatchMode=yes -o ConnectTimeout=10 $tmpTgz "${HostAddr}:/tmp/rp-dist.tar.gz"
    if ($LASTEXITCODE -ne 0) { throw "scp 上传 rp-dist.tar.gz 失败 ($LASTEXITCODE)" }

    ssh -i $KeyPath -o BatchMode=yes -o ConnectTimeout=10 $HostAddr "rm -rf $RemoteRoot/assets && tar -C $RemoteRoot -xzf /tmp/rp-dist.tar.gz && rm -f /tmp/rp-dist.tar.gz && chown -R www:www $RemoteRoot"
    if ($LASTEXITCODE -ne 0) { throw "远端解压或设置权限失败 ($LASTEXITCODE)" }

    if (-not $SkipDownloads) {
        $installers = @(
            "Starlore-Android-arm64.apk",
            "Starlore-Portable-x64.exe",
            "Starlore-Setup-x64.exe",
            "Starlore-x64.msi"
        ) | ForEach-Object { Join-Path $RepoRoot "release\$_" } | Where-Object { Test-Path $_ }

        if ($installers.Count -gt 0) {
            Write-Host "[3/4] 上传 $($installers.Count) 个安装包至 ${RemoteRoot}/downloads/ ..." -ForegroundColor Cyan
            scp -i $KeyPath -o BatchMode=yes -o ConnectTimeout=10 @installers "${HostAddr}:${RemoteRoot}/downloads/"
            if ($LASTEXITCODE -ne 0) { throw "scp 上传安装包失败 ($LASTEXITCODE)" }

            ssh -i $KeyPath -o BatchMode=yes -o ConnectTimeout=10 $HostAddr "chown -R www:www $RemoteRoot/downloads && ls -lh $RemoteRoot/downloads/"
            if ($LASTEXITCODE -ne 0) { throw "远端更新 downloads 权限失败 ($LASTEXITCODE)" }
        } else {
            Write-Host "[3/4] release/ 下未找到安装包，跳过 downloads 上传" -ForegroundColor Yellow
        }
    } else {
        Write-Host "[3/4] 跳过安装包上传 (-SkipDownloads)" -ForegroundColor Yellow
    }

    Write-Host "[4/4] 校验线上访问 $SiteUrl ..." -ForegroundColor Cyan
    $resp = Invoke-WebRequest -Uri $SiteUrl -UseBasicParsing -TimeoutSec 10
    $okAsset = $resp.Content -match '/rp/assets/index-[^"]+\.js'
    Write-Host ("HTTP {0} | 含 /rp/assets/ 入口脚本: {1}" -f $resp.StatusCode, $okAsset) -ForegroundColor Green
    if ($resp.StatusCode -ne 200 -or -not $okAsset) {
        throw "线上校验未通过"
    }
}
finally {
    Remove-Item $tmpTgz -Force -ErrorAction SilentlyContinue
    if (-not $KeepRpDist -and -not $SkipBuild) {
        Write-Host "恢复本地 dist/ 为根路径 (/) 构建..." -ForegroundColor DarkGray
        Remove-Item Env:VITE_BASE -ErrorAction SilentlyContinue
        npm run build | Out-Null
    }
    Pop-Location
}
