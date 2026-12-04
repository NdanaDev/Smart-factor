import 'dart:async';
import 'dart:convert';
import 'dart:io' show SocketException;

import 'package:http/http.dart' as http;

/// An error from the API, in the contract format
/// `{ "error": { "code", "message", "details"? } }`, or a network failure.
class ApiException implements Exception {
  ApiException({required this.status, required this.code, required this.message, this.details});

  /// No response at all: offline, wrong URL, server down or timed out.
  factory ApiException.network() => ApiException(
        status: 0,
        code: networkError,
        message: "Can't reach Smart-Factor. Check your connection and try again.",
      );

  static const networkError = 'NETWORK_ERROR';

  final int status;
  final String code;

  /// Plain-language message from the API, safe to show to the user.
  final String message;
  final Map<String, dynamic>? details;

  bool get isNetwork => code == networkError;

  @override
  String toString() => 'ApiException($status $code: $message)';
}

/// Thin JSON client for the Smart-Factor API. Knows nothing about sessions;
/// callers pass the bearer token they need (sign-up or access).
class ApiClient {
  ApiClient({required String baseUrl, http.Client? httpClient, this.timeout = const Duration(seconds: 15)})
      : _base = baseUrl.endsWith('/') ? baseUrl.substring(0, baseUrl.length - 1) : baseUrl,
        _http = httpClient ?? http.Client();

  final String _base;
  final http.Client _http;
  final Duration timeout;

  /// [headers] adds request headers, e.g. `Idempotency-Key` for payments.
  Future<Map<String, dynamic>> post(String path, {Map<String, dynamic>? body, String? bearer, Map<String, String>? headers}) =>
      _send('POST', path, body: body, bearer: bearer, headers: headers);

  Future<Map<String, dynamic>> get(String path, {String? bearer}) => _send('GET', path, bearer: bearer);

  Future<Map<String, dynamic>> put(String path, {Map<String, dynamic>? body, String? bearer}) =>
      _send('PUT', path, body: body, bearer: bearer);

  Future<Map<String, dynamic>> _send(String method, String path,
      {Map<String, dynamic>? body, String? bearer, Map<String, String>? headers}) async {
    final request = http.Request(method, Uri.parse('$_base$path'))
      ..headers['Accept'] = 'application/json'
      ..headers.addAll(headers ?? const {});
    if (bearer != null) request.headers['Authorization'] = 'Bearer $bearer';
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    final http.Response response;
    try {
      response = await http.Response.fromStream(await _http.send(request).timeout(timeout));
    } on TimeoutException {
      throw ApiException.network();
    } on SocketException {
      throw ApiException.network();
    } on http.ClientException {
      throw ApiException.network();
    }

    final decoded = _decode(response.body);
    if (response.statusCode >= 200 && response.statusCode < 300) {
      return decoded ?? const {};
    }
    final error = decoded?['error'];
    if (error is Map<String, dynamic>) {
      final details = error['details'];
      throw ApiException(
        status: response.statusCode,
        code: error['code'] as String? ?? 'UNKNOWN',
        message: error['message'] as String? ?? 'Something went wrong',
        details: details is Map<String, dynamic> ? details : null,
      );
    }
    throw ApiException(status: response.statusCode, code: 'UNKNOWN', message: 'Something went wrong. Try again.');
  }

  static Map<String, dynamic>? _decode(String body) {
    if (body.isEmpty) return null;
    try {
      final value = jsonDecode(body);
      return value is Map<String, dynamic> ? value : null;
    } on FormatException {
      return null;
    }
  }

  void close() => _http.close();
}
