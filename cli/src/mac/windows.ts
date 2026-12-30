export const windows = process.platform === "win32";

/**
 * A command for the Windows PowerShell that comes with Windows. The script holds no data from outside: that goes in the environment.
 * PSModulePath is left out because PowerShell 7 sets one that breaks this older one.
 */
export function powershell(script: string, data: Record<string, string> = {}): { cmd: string[]; env: Record<string, string | undefined>; windowsHide: true } {
  const env: Record<string, string | undefined> = { ...process.env, AGENTDM_KEY: undefined };
  for (const name of Object.keys(env)) if (name.toLowerCase() === "psmodulepath") delete env[name];
  const encoded = Buffer.from(`$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"; [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false\n${script}`, "utf16le").toString("base64");
  return { cmd: ["powershell.exe", "-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], env: { ...env, ...data }, windowsHide: true };
}

export const COPY = `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())))`;

/** Prints the path of a copied file, or writes the copied image and prints where. */
export const CLIPBOARD = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$board = [Windows.Forms.Clipboard]
if ($board::ContainsFileDropList()) { [Console]::Write($board::GetFileDropList()[0]) }
elseif ($board::ContainsImage()) { $board::GetImage().Save($env:AGENTDM_OUT, [Drawing.Imaging.ImageFormat]::Png); [Console]::Write($env:AGENTDM_OUT) }`;

/** Any image Windows can read as a PNG: upright, and at most 1568 on its longest edge. */
export const SHRINK = `Add-Type -AssemblyName System.Drawing
$image = [Drawing.Image]::FromFile($env:AGENTDM_IN)
if ($image.PropertyIdList -contains 274) {
  $turn = @{ 2 = "RotateNoneFlipX"; 3 = "Rotate180FlipNone"; 4 = "Rotate180FlipX"; 5 = "Rotate90FlipX"; 6 = "Rotate90FlipNone"; 7 = "Rotate270FlipX"; 8 = "Rotate270FlipNone" }[[int]$image.GetPropertyItem(274).Value[0]]
  if ($turn) { $image.RotateFlip([Drawing.RotateFlipType]$turn) }
}
$by = [Math]::Min(1, 1568 / [Math]::Max($image.Width, $image.Height))
$small = New-Object Drawing.Bitmap ([Math]::Max(1, [int]($image.Width * $by))), ([Math]::Max(1, [int]($image.Height * $by)))
$draw = [Drawing.Graphics]::FromImage($small)
$draw.InterpolationMode = "HighQualityBicubic"
$draw.PixelOffsetMode = "HighQuality"
$draw.DrawImage($image, 0, 0, $small.Width, $small.Height)
$small.Save($env:AGENTDM_OUT, [Drawing.Imaging.ImageFormat]::Png)`;

/** Records a WAV with Windows' own recorder while the second file exists. */
export const RECORD = `$mci = Add-Type -Name Mci -Namespace AgentDm -PassThru -MemberDefinition '[DllImport("winmm.dll", CharSet = CharSet.Unicode)] public static extern int mciSendStringW(string command, System.Text.StringBuilder answer, int size, IntPtr window);'
function Send($command) { if ($mci::mciSendStringW($command, $null, 0, [IntPtr]::Zero)) { [Console]::Write("refused"); exit 1 } }
Send "open new type waveaudio alias voice"
Send "set voice time format ms bitspersample 16 channels 1 samplespersec 16000 bytespersec 32000 alignment 2"
Send "record voice"
$end = (Get-Date).AddSeconds([int]$env:AGENTDM_SECONDS)
while ((Get-Date) -lt $end -and (Test-Path -LiteralPath $env:AGENTDM_GO)) { Start-Sleep -Milliseconds 100 }
Send "stop voice"
Send ('save voice "' + $env:AGENTDM_OUT + '"')
Send "close voice"`;
