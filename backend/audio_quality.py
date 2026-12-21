"""Inspect source audio and encode club downloads from the retained original."""
import json
import math
import re
import subprocess


LOCAL_FORMATS = {
    '.wav': 'wav', '.aiff': 'aiff', '.aif': 'aiff', '.flac': 'flac',
    '.mp3': 'mp3', '.m4a': 'mov', '.aac': 'aac', '.ogg': 'ogg', '.opus': 'ogg',
}
LOCAL_LIMIT = 500 * 1024 * 1024
PEAK_TARGET = -1.0
ALLOWED_DEMUXERS = 'wav,aiff,flac,mp3,mov,aac,ogg,matroska,webm'


def input_options(path, forced=None):
    options = ['-protocol_whitelist', 'file', '-format_whitelist', ALLOWED_DEMUXERS]
    return [*options, *(['-f', forced] if forced else []), '-i', str(path)]


def inspect_audio(path, forced=None):
    data = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', *input_options(path, forced), '-select_streams', 'a:0',
        '-show_entries',
        'stream=codec_name,channels,sample_rate,bit_rate,bits_per_raw_sample,bits_per_sample:format=duration:format_tags=title,artist',
        '-of', 'json',
    ], timeout=30, stderr=subprocess.PIPE))
    stream = data['streams'][0]
    duration = float(data['format']['duration'])
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError('Durée audio invalide.')
    codec = stream['codec_name']
    if not (codec in {'aac', 'alac', 'flac', 'mp3', 'opus', 'vorbis'} or codec.startswith('pcm_')):
        raise ValueError('Codec audio non pris en charge.')
    return {
        'codec': codec, 'channels': int(stream['channels']), 'sampleRate': int(stream['sample_rate']),
        'bitRate': int(stream['bit_rate']) if stream.get('bit_rate', '').isdigit() else None,
        'bitDepth': next((int(value) for key in ('bits_per_raw_sample', 'bits_per_sample')
                          if (value := stream.get(key)) and str(value).isdigit() and int(value)), None),
        'lossless': codec in {'flac', 'alac'} or codec.startswith('pcm_'),
        'duration': duration, 'tags': data['format'].get('tags', {}),
    }


def true_peak(path):
    result = subprocess.run([
        'ffmpeg', '-hide_banner', '-nostdin', '-nostats', '-xerror', '-loglevel', 'info',
        *input_options(path), '-map', '0:a:0',
        '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-',
    ], check=True, capture_output=True, text=True, timeout=600)
    peaks = re.findall(r'^\s*Peak:\s*(-?(?:\d+(?:\.\d+)?|inf))\s+dBFS', result.stderr, re.M)
    if not peaks:
        raise ValueError('Mesure des crêtes indisponible.')
    return float(peaks[-1])


def encode_club(source, output, profile):
    if profile == 'mp3':
        codec = ['-c:a', 'libmp3lame', '-b:a', '320k']
    else:
        codec = ['-c:a', 'pcm_s16be']
    # Measure after resampling and encoding as both can change the peaks.
    gain = min(0.0, PEAK_TARGET - true_peak(source))
    for _ in range(3):
        subprocess.run([
            'ffmpeg', '-v', 'error', '-nostdin', '-xerror', '-y', *input_options(source),
            '-map', '0:a:0', '-map_metadata', '-1', '-vn', '-ac', '2', '-ar', '44100',
            '-af', f'volume={gain:.2f}dB', *codec, str(output),
        ], check=True, capture_output=True, timeout=600)
        peak = true_peak(output)
        if peak <= PEAK_TARGET:
            return
        gain -= peak - PEAK_TARGET + 0.3
    raise ValueError('Crêtes trop élevées après encodage.')
