import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const command=`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Select resume and portfolio folder'
$dialog.ShowNewFolderButton = $false
if ($env:RECRUITMENT_PICKER_PATH -and (Test-Path -LiteralPath $env:RECRUITMENT_PICKER_PATH -PathType Container)) {
 $dialog.SelectedPath = $env:RECRUITMENT_PICKER_PATH
}
$owner=New-Object System.Windows.Forms.Form
$owner.TopMost=$true
$owner.ShowInTaskbar=$false
$owner.Opacity=0.01
$owner.Width=1
$owner.Height=1
$owner.StartPosition=[System.Windows.Forms.FormStartPosition]::CenterScreen
try {
 $owner.Show()
 $owner.Activate()
 $owner.BringToFront()
 if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($dialog.SelectedPath) }
} finally { $dialog.Dispose(); $owner.Dispose() }
`;
export async function chooseFolder(initialPath=''){
 if(process.platform!=='win32')throw Object.assign(new Error('此系统暂不支持原生选择窗口，请手工输入路径'),{status:400});
 try{const {stdout}=await run('powershell.exe',['-NoProfile','-STA','-Command',command],{encoding:'utf8',windowsHide:false,timeout:90000,env:{...process.env,RECRUITMENT_PICKER_PATH:initialPath}});return stdout.trim();}
 catch{throw Object.assign(new Error('未能打开文件夹选择窗口，请手工输入路径'),{status:400});}
}
