param([Parameter(Mandatory=$true)][string]$Path,[switch]$Sample)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime] | Out-Null
[Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapPixelFormat,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapAlphaMode,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.ExifOrientationMode,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.ColorManagementMode,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime] | Out-Null
$asTask=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$generic=$asTask | Where-Object { $_.IsGenericMethodDefinition -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$action=$asTask | Where-Object { !$_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Await-Result($op,[type]$type){$task=$generic.MakeGenericMethod($type).Invoke($null,@($op));$task.GetAwaiter().GetResult()}
function Await-Action($op){$task=$action.Invoke($null,@($op));[void]$task.GetAwaiter().GetResult()}
try {
 $file=Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
 $pdf=Await-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
 if($pdf.PageCount -gt 20 -and !$Sample){throw 'OCR supports up to 20 pages'}
 $lang=[Windows.Globalization.Language]::new('zh-Hans-CN')
 $ocr=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
 if(!$ocr){$ocr=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()}
 if(!$ocr){throw 'No installed OCR language'}
 $lines=New-Object System.Collections.Generic.List[string]
 if($Sample -and $pdf.PageCount -gt 20){$indices=0..19 | ForEach-Object {[int][Math]::Floor($_*($pdf.PageCount-1)/19)}}else{$indices=0..($pdf.PageCount-1)}
 $limit=[int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
 # Leave headroom for PDF renderer rounding, and constrain the decoded bitmap itself.
 $safe=[Math]::Min(4000,[Math]::Max(1,$limit-64))
 $failed=New-Object System.Collections.Generic.List[string]
 $clock=[System.Diagnostics.Stopwatch]::StartNew()
 $visited=0
 function Read-Region($page,$rect,$width,$height){
  $stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  try {
   $options=[Windows.Data.Pdf.PdfPageRenderOptions]::new()
   if($null -ne $rect){$options.SourceRect=$rect}
   $scale=[Math]::Min(2.5,$safe/[Math]::Max($width,$height))
   $options.DestinationWidth=[uint32][Math]::Max(1,[Math]::Floor($width*$scale))
   $options.DestinationHeight=[uint32][Math]::Max(1,[Math]::Floor($height*$scale))
   Await-Action ($page.RenderToStreamAsync($stream,$options))
   $stream.Seek(0)
   $decoder=Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
   $transform=[Windows.Graphics.Imaging.BitmapTransform]::new()
   $factor=[Math]::Min(1,$safe/[Math]::Max($decoder.PixelWidth,$decoder.PixelHeight))
   $transform.ScaledWidth=[uint32][Math]::Max(1,[Math]::Floor($decoder.PixelWidth*$factor))
   $transform.ScaledHeight=[uint32][Math]::Max(1,[Math]::Floor($decoder.PixelHeight*$factor))
   $bitmap=Await-Result ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore,$transform,[Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,[Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
   try{
    if($bitmap.PixelWidth -gt $limit -or $bitmap.PixelHeight -gt $limit){throw 'Decoded image exceeds OCR pixel limit'}
    $result=Await-Result ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult]);foreach($line in $result.Lines){$line.Text}
   }finally{$bitmap.Dispose()}
  }finally{$stream.Dispose()}
 }
 foreach($i in $indices){
  if($clock.Elapsed.TotalSeconds -gt 140){break}
  $visited++
  $page=$null
  try {
   $page=$pdf.GetPage($i);$w=[double]$page.Size.Width;$h=[double]$page.Size.Height
   if($w -le 0 -or $h -le 0){throw 'Invalid page dimensions'}
   # Very long pages are read in overlapping sections, in natural reading order.
   $ratio=[Math]::Max($w,$h)/[Math]::Min($w,$h)
   if($ratio -gt 2.5){
    $count=[int][Math]::Min(8,[Math]::Ceiling($ratio/2));$vertical=$h -ge $w;$length=if($vertical){$h}else{$w};$step=$length/$count;$overlap=[Math]::Min(24,$step*0.05)
    $regionLines=New-Object System.Collections.Generic.List[string]
    try{
     for($j=0;$j -lt $count;$j++){
      if($clock.Elapsed.TotalSeconds -gt 140){$failed.Add(('Page '+($i+1)+': OCR time budget reached'));break}
      $start=[Math]::Max(0,$j*$step-$overlap);$end=[Math]::Min($length,($j+1)*$step+$overlap);$extent=$end-$start
       $rect=([Windows.Data.Pdf.PdfPageRenderOptions]::new()).SourceRect
      if($vertical){$rect.X=0;$rect.Y=$start;$rect.Width=$w;$rect.Height=$extent;$rw=$w;$rh=$extent}else{$rect.X=$start;$rect.Y=0;$rect.Width=$extent;$rect.Height=$h;$rw=$extent;$rh=$h}
      try{foreach($line in (Read-Region $page $rect $rw $rh)){if($line){$regionLines.Add($line)}}}catch{$failed.Add(('Page '+($i+1)+' region '+($j+1)+': '+$_.Exception.Message))}
     }
     if(!$regionLines.Count -and $clock.Elapsed.TotalSeconds -le 140){foreach($line in (Read-Region $page $null $w $h)){if($line){$regionLines.Add($line)}}}
     foreach($line in $regionLines){$lines.Add($line)}
    }catch{foreach($line in (Read-Region $page $null $w $h)){if($line){$lines.Add($line)}}}
   }else{foreach($line in (Read-Region $page $null $w $h)){if($line){$lines.Add($line)}}}
  }catch{$failed.Add(('Page '+($i+1)+': '+$_.Exception.Message))}finally{if($page){$page.Dispose()}}
 }
 $text=($lines -join "`n").Trim()
 if(!$text){throw ('No text recognized'+$(if($failed.Count){'; '+$failed[0]}else{''}))}
 @{text=$text;failed_pages=$failed.Count;sampled_pages=$visited;total_pages=$pdf.PageCount}|ConvertTo-Json -Compress
}catch{@{error=$_.Exception.Message}|ConvertTo-Json -Compress}
