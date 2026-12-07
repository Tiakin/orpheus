#ifndef AppVersion
  #error AppVersion must be supplied by the build script.
#endif

#ifndef PayloadDir
  #define PayloadDir "..\build\stable-win-x64"
#endif

[Setup]
AppName=Orpheus
AppVersion={#AppVersion}
AppPublisher=Collectif Pixel
CreateAppDir=no
Uninstallable=no
PrivilegesRequired=lowest
DisableWelcomePage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
CloseApplications=no
RestartApplications=no
WizardStyle=modern
Compression=lzma2/max
OutputDir=..\artifacts
OutputBaseFilename=Orpheus-Setup
SetupIconFile=..\build\stable-win-x64\Orpheus\Resources\app.ico

[Files]
Source: "{#PayloadDir}\Orpheus-Setup.exe"; Flags: dontcopy
Source: "{#PayloadDir}\Orpheus-Setup.metadata.json"; Flags: dontcopy
Source: "{#PayloadDir}\Orpheus-Setup.tar.zst"; Flags: dontcopy nocompression

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  PayloadDir: String;
  ResultCode: Integer;
begin
  Result := '';
  ExtractTemporaryFile('Orpheus-Setup.exe');
  ExtractTemporaryFile('Orpheus-Setup.metadata.json');
  ExtractTemporaryFile('Orpheus-Setup.tar.zst');

  PayloadDir := ExpandConstant('{tmp}\.installer');
  if not ForceDirectories(PayloadDir) then begin
    Result := 'Could not prepare the Orpheus installer files.';
    exit;
  end;
  if not RenameFile(ExpandConstant('{tmp}\Orpheus-Setup.metadata.json'),
    PayloadDir + '\Orpheus-Setup.metadata.json') then begin
    Result := 'Could not prepare the Orpheus installer metadata.';
    exit;
  end;
  if not RenameFile(ExpandConstant('{tmp}\Orpheus-Setup.tar.zst'),
    PayloadDir + '\Orpheus-Setup.tar.zst') then begin
    Result := 'Could not prepare the Orpheus application package.';
    exit;
  end;

  if not Exec(ExpandConstant('{tmp}\Orpheus-Setup.exe'), '', '',
    SW_SHOWNORMAL, ewWaitUntilTerminated, ResultCode) then
    Result := 'Could not start the Orpheus installer. Windows error: ' + IntToStr(ResultCode)
  else if ResultCode <> 0 then
    Result := 'The Orpheus installer failed with exit code ' + IntToStr(ResultCode) + '.';
end;
