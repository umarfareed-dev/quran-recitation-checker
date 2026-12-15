// Tarteel API — Flutter integration example
// pubspec.yaml: http, web_socket_channel, record
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:record/record.dart';
import 'package:web_socket_channel/io.dart';

const kBase = 'http://localhost:7332';
const kWsBase = 'ws://localhost:7332';
const kApiKey = 'YOUR_API_KEY'; // keep out of source control (use --dart-define)

Map<String, String> get _headers => {'x-api-key': kApiKey, 'Content-Type': 'application/json'};

/// 1) Tajweed data: verses + words with QCF glyph codes, page/line and font URLs.
Future<Map<String, dynamic>> fetchSurah(int surah) async {
  final r = await http.get(Uri.parse('$kBase/api/v1/surah/$surah'), headers: _headers);
  if (r.statusCode != 200) throw Exception('Surah fetch failed ${r.statusCode}: ${r.body}');
  return jsonDecode(r.body) as Map<String, dynamic>;
}

/// 2) Load a page font from the server (tajweed = COLR v4 colored font, else plain v2).
final _loadedFonts = <String>{};
Future<String> ensurePageFont(Map<String, dynamic> font, {bool tajweed = true}) async {
  final family = tajweed ? 'qtj${font['page']}' : 'qv2${font['page']}';
  if (_loadedFonts.contains(family)) return family;
  final url = '$kBase${tajweed ? font['tajweed_ttf'] : font['v2_ttf']}';
  final res = await http.get(Uri.parse(url));
  final loader = FontLoader(family)..addFont(Future.value(ByteData.sublistView(res.bodyBytes)));
  await loader.load();
  _loadedFonts.add(family);
  return family;
}
// Render each word: Text(word['glyph'], style: TextStyle(fontFamily: family))
// Group words by word['page'] and word['line'] to rebuild the exact mushaf lines.
// word['matcher_word_id'] links a word to the recitation results below.

/// 3) Live recitation: stream 16 kHz mono PCM16 to /ws/live, get mistakes back in real time.
class TarteelLive {
  IOWebSocketChannel? _ch;
  final _rec = AudioRecorder();
  StreamSubscription<Uint8List>? _mic;

  Future<void> start(int surah, void Function(Map<String, dynamic> data) onUpdate) async {
    _ch = IOWebSocketChannel.connect(
      Uri.parse('$kWsBase/ws/live?surah=$surah'),
      headers: {'x-api-key': kApiKey}, // or add &api_key=... to the URL
    );
    _ch!.stream.listen((msg) {
      final m = jsonDecode(msg as String) as Map<String, dynamic>;
      final data = (m['data'] as Map).cast<String, dynamic>();
      // m['type']: 'session' | 'ready' | 'update'
      // data['words']    -> [{id, status: correct|wrong|current|listening|pending, error}]
      // data['mistakes'] -> [{verse_key, ayah, position, expected, type: wrong_word|skipped|tashkeel}]
      // data['current']  -> next expected word {verse_key, ayah, position, expected}
      onUpdate(data);
    });
    if (!await _rec.hasPermission()) throw Exception('Mic permission denied');
    final stream = await _rec.startStream(const RecordConfig(
      encoder: AudioEncoder.pcm16bits, sampleRate: 16000, numChannels: 1));
    _mic = stream.listen((chunk) => _ch?.sink.add(chunk));
  }

  Future<void> stop() async {
    await _mic?.cancel();
    await _rec.stop();
    _ch?.sink.add(jsonEncode({'type': 'CloseStream'}));
    await _ch?.sink.close();
  }
}

/// 4) Without streaming: check a full transcript (e.g. from on-device STT).
Future<Map<String, dynamic>> checkTranscript(int surah, String arabicText) async {
  final r = await http.post(Uri.parse('$kBase/api/v1/recitation/check'),
      headers: _headers, body: jsonEncode({'surah': surah, 'transcript': arabicText}));
  return jsonDecode(r.body) as Map<String, dynamic>;
}
