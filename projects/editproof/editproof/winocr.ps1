param([Parameter(Mandatory=$true)][string]$InputDir,
      [Parameter(Mandatory=$true)][string]$Locale)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
$awaitMethod = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-EditProofOperation($Operation, [Type]$ReturnType) {
    $task = $awaitMethod.MakeGenericMethod($ReturnType).Invoke($null,@($Operation))
    return $task.GetAwaiter().GetResult()
}
$language = [Windows.Globalization.Language]::new($Locale)
$ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if($null -eq $ocr){ throw 'Missing OCR language pack' }
$results = [System.Collections.Generic.List[object]]::new()
foreach($file in (Get-ChildItem -LiteralPath $InputDir -Filter '*.png' -File | Sort-Object Name)){
    $f = Wait-EditProofOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file.FullName)) ([Windows.Storage.StorageFile])
    $s = Wait-EditProofOperation ($f.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    try {
        $decoder = Wait-EditProofOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Wait-EditProofOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        try {
            $r = Wait-EditProofOperation ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
            $results.Add(@{key=$file.BaseName; lines=@($r.Lines | ForEach-Object { $_.Text })})
        } finally { $bitmap.Dispose() }
    } finally { $s.Dispose() }
}
ConvertTo-Json -InputObject ($results.ToArray()) -Compress -Depth 4
