import Foundation

@main struct PMReadinessTests {
    static func main() throws {
        func check(_ condition: @autoclosure () -> Bool, _ message: String) throws {
            if !condition() { throw NSError(domain: message, code: 1) }
        }
        let request = PMReadiness.request()
        try check(request.url?.absoluteString == "https://voxloom.cloud.run/relay/v1/readiness", "fixed URL")
        try check(request.httpMethod == "GET" && request.httpBody == nil && !request.httpShouldHandleCookies, "anonymous request")
        try check(request.timeoutInterval == 5 && PMReadiness.retryInterval == 300, "bounded timing")
        var gate = PMReadinessGate()
        let now = Date(timeIntervalSince1970: 1_000)
        try check(gate.shouldCheck(now: now, retry: false), "first check")
        try check(!gate.shouldCheck(now: now.addingTimeInterval(299), retry: false), "rate limit")
        try check(gate.shouldCheck(now: now.addingTimeInterval(299), retry: true), "manual retry")
        try check(gate.shouldCheck(now: now.addingTimeInterval(599), retry: false), "later retry")
        let good = Data(#"{"ready":true,"protocol":"voxloom.pm-relay.v1","admission":"signed-members.v1"}"#.utf8)
        func response(_ status: Int, _ url: URL = PMReadiness.url, _ contentType: String = "application/json") -> HTTPURLResponse {
            HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type":contentType])!
        }
        try check(PMReadiness.accepts(good, response(200)), "ready")
        try check(!PMReadiness.accepts(good, response(403)), "private")
        try check(!PMReadiness.accepts(good, response(200, URL(string:"https://evil.example/relay/v1/readiness")!)), "redirect")
        try check(!PMReadiness.accepts(good, response(200, PMReadiness.url, "text/plain")), "content type")
        try check(!PMReadiness.accepts(Data(repeating: 32, count: 4097), response(200)), "size bound")
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let task = session.dataTask(with: request)
        var redirected: URLRequest? = request
        PMNoRedirect().urlSession(session, task: task, willPerformHTTPRedirection: response(302), newRequest: request) { redirected = $0 }
        try check(redirected == nil, "redirect refused")
        for bad in [#"{"ready":1,"protocol":"voxloom.pm-relay.v1","admission":"signed-members.v1"}"#,
                    #"{"ready":true,"protocol":"other","admission":"signed-members.v1"}"#,
                    #"{"ready":true,"protocol":"voxloom.pm-relay.v1","admission":"signed-members.v1","url":"https://evil.example"}"#] {
            try check(!PMReadiness.accepts(Data(bad.utf8), response(200)), "bad payload")
        }
        try check((try? PMTransport.endpoint(PMTransport.official)) == nil, "no bypass")
        let official = try PMTransport.endpoint(PMTransport.official, allowOfficial:true)
        try check(official.absoluteString == "wss://voxloom.cloud.run/relay/v1/connect", "official endpoint")
        try check((try? PMTransport.endpoint("https://voxloom.cloud.run.evil.example/path")) == nil, "invalid path")
        let custom = try PMTransport.endpoint("https://custom.example")
        try check(custom.absoluteString == "wss://custom.example/relay/v1/connect", "custom endpoint")
        var original = PMBook(); original.origin = "https://custom.example"
        let restored = try JSONDecoder().decode(PMBook.self, from: JSONEncoder().encode(original))
        try check(restored.origin == original.origin, "preserve custom")
        original.origin = ""
        let off = try JSONDecoder().decode(PMBook.self, from: JSONEncoder().encode(original))
        try check(off.origin.isEmpty, "preserve off")
        print("PM readiness checks passed")
    }
}
