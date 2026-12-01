# Generates test/fixtures/tts-speech-16k.wav with Windows' built-in speech synthesizer (`npm run fixture` runs it
# when the file is missing). Writes straight to a file: nothing is played through the speakers.
# Layout: 1.5 s silence, sentence, 2.0 s silence, sentence, 1.5 s silence.
param([string]$Out = (Join-Path $PSScriptRoot '..\test\fixtures\tts-speech-16k.wav'))

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
  16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$path = [System.IO.Path]::GetFullPath($Out)
$synth.SetOutputToWaveFile($path, $format)

$prompt = New-Object System.Speech.Synthesis.PromptBuilder
$prompt.AppendBreak([TimeSpan]::FromMilliseconds(1500))
$prompt.AppendText('Thanks everyone. Let me quickly walk you through the plan for this sprint.')
$prompt.AppendBreak([TimeSpan]::FromMilliseconds(2000))
$prompt.AppendText('First we finish the overlay, and then we wire up voice detection.')
$prompt.AppendBreak([TimeSpan]::FromMilliseconds(1500))
$synth.Speak($prompt)
$voice = $synth.Voice.Name
$synth.Dispose()
Write-Output "wrote $path ($((Get-Item $path).Length) bytes, voice: $voice)"
