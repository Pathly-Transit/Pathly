import Foundation

/// Fetches live times for the widget rows the way the app does: the rider's Firebase sign-in
/// (a refresh token the app left in the app group) traded for an ID token, then the
/// getRoutesLiveStatus callable over HTTPS.
enum LiveTimes {
  private struct TokenResponse: Decodable {
    let id_token: String
    let refresh_token: String?
  }

  private struct Prediction: Decodable {
    let minutes: Double
    let live: Bool
  }

  private struct Predictions: Decodable {
    let towardDirection1: [Prediction]
    let towardDirection0: [Prediction]
  }

  private struct RouteData: Decodable {
    let routeId: String
    let stopPredictions: Predictions
  }

  private struct RouteResult: Decodable {
    let ok: Bool
    let data: RouteData?
  }

  private struct CallableResponse: Decodable {
    struct Result: Decodable { let results: [RouteResult] }
    let result: Result
  }

  /// A refresh this soon after the last one reuses it.
  static let minimumInterval: TimeInterval = 60

  /// New times for the stored rows, saved to the app group; nil when there's nothing to fetch or it failed.
  @discardableResult
  static func refresh(force: Bool = false) async -> WidgetSnapshot? {
    let rows = WidgetStore.rows
    guard !rows.isEmpty, var auth = WidgetStore.auth else { return nil }
    let previous = WidgetStore.snapshot
    if !force, let previous, Date().timeIntervalSince(previous.updated) < minimumInterval { return previous }

    do {
      let token = try await idToken(&auth)
      let fetchedAt = Date()
      let results = try await routesLiveStatus(rows, auth: auth, idToken: token)
      let snapshot = WidgetSnapshot(
        updatedAt: fetchedAt.timeIntervalSince1970 * 1000,
        rows: rows.enumerated().map { index, row in
          guard index < results.count, results[index].ok, let data = results[index].data, data.routeId == row.routeId else {
            return WidgetSnapshot.Row(key: row.key, departures: previous?.rows.first(where: { $0.key == row.key })?.departures ?? [])
          }
          let predictions = row.directionId == 1 ? data.stopPredictions.towardDirection1 : data.stopPredictions.towardDirection0
          let departures = predictions
            .map { WidgetDeparture(at: (fetchedAt.timeIntervalSince1970 + $0.minutes * 60) * 1000, live: $0.live) }
            .sorted { $0.at < $1.at }
          return WidgetSnapshot.Row(key: row.key, departures: Array(departures.prefix(6)))
        }
      )
      WidgetStore.save(snapshot)
      return snapshot
    } catch {
      return nil
    }
  }

  private static func idToken(_ auth: inout WidgetAuth) async throws -> String {
    var components = URLComponents(string: "https://securetoken.googleapis.com/v1/token")!
    components.queryItems = [URLQueryItem(name: "key", value: auth.apiKey)]
    var request = URLRequest(url: components.url!, timeoutInterval: 10)
    request.httpMethod = "POST"
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    request.setValue(pathlyBundleId, forHTTPHeaderField: "X-Ios-Bundle-Identifier")
    var form = URLComponents()
    form.queryItems = [URLQueryItem(name: "grant_type", value: "refresh_token"), URLQueryItem(name: "refresh_token", value: auth.refreshToken)]
    request.httpBody = form.percentEncodedQuery?.data(using: .utf8)
    let (data, response) = try await URLSession.shared.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.userAuthenticationRequired) }
    let token = try JSONDecoder().decode(TokenResponse.self, from: data)
    if let next = token.refresh_token, next != auth.refreshToken {
      auth.refreshToken = next
      WidgetStore.save(auth)
    }
    return token.id_token
  }

  private static func routesLiveStatus(_ rows: [WidgetRow], auth: WidgetAuth, idToken: String) async throws -> [RouteResult] {
    let url = URL(string: "https://us-central1-\(auth.projectId).cloudfunctions.net/getRoutesLiveStatus")!
    var request = URLRequest(url: url, timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(idToken)", forHTTPHeaderField: "Authorization")
    let routes = rows.map { row in
      ["agencyId": row.agencyId, "routeId": row.routeId, "direction1StopId": row.direction1StopId, "direction0StopId": row.direction0StopId]
    }
    request.httpBody = try JSONSerialization.data(withJSONObject: ["data": ["routes": routes]])
    let (data, response) = try await URLSession.shared.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
    return try JSONDecoder().decode(CallableResponse.self, from: data).result.results
  }
}
