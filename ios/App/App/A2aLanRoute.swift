// A Flybots share's mDNS name is only a route hint. The race below sends
// no HTTP, path or key. URLSession verifies the original pin again before
// sending the one real request, even if the IP changed after the probe.
import Foundation
import Darwin
import Network
import Security

struct A2aLanRoute {
    let host: String
    let port: UInt16
    let pin: String

    var name: String {
        let digest = A2aPin.sha256Hex(Data(("flybots-a2a-v1:" + pin).utf8))
        return "fb-" + digest.prefix(24) + ".local"
    }

    init?(_ agentUrl: String, pin: String) {
        guard let url = URLComponents(string: agentUrl), url.scheme == "https",
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              let host = url.host, Self.unicast(host) != nil,
              let port = url.port, (1024...65535).contains(port),
              A2aConnection.agentPath(agentUrl) != nil,
              QcaIds.matches(pin, "^[0-9a-f]{64}\\z") else { return nil }
        self.host = host
        self.port = UInt16(port)
        self.pin = pin
    }

    private static func unicast(_ host: String) -> UInt32? {
        var ip = in_addr()
        guard inet_pton(AF_INET, host, &ip) == 1 else { return nil }
        let value = UInt32(bigEndian: ip.s_addr)
        let first = value >> 24
        guard first > 0, first != 127, first < 224, value >> 16 != 0xa9fe else { return nil }
        return value
    }

    static func onLink(_ candidate: String, address: UInt32, mask: UInt32) -> Bool {
        guard let ip = unicast(candidate), mask != 0, mask != UInt32.max,
              (ip & mask) == (address & mask) else { return false }
        let suffix = ip & ~mask
        return suffix != 0 && suffix != ~mask && ip != address
    }

    private static func local(_ candidate: String) -> Bool {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let head else { return false }
        defer { freeifaddrs(head) }
        var node: UnsafeMutablePointer<ifaddrs>? = head
        while let item = node?.pointee {
            node = item.ifa_next
            let flags = Int32(item.ifa_flags)
            guard flags & IFF_UP != 0, flags & IFF_MULTICAST != 0, flags & (IFF_LOOPBACK | IFF_POINTOPOINT) == 0,
                  let ip = item.ifa_addr, ip.pointee.sa_family == AF_INET,
                  let mask = item.ifa_netmask else { continue }
            func number(_ value: UnsafeMutablePointer<sockaddr>) -> UInt32 {
                value.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            }
            if onLink(candidate, address: number(ip), mask: number(mask)) { return true }
        }
        return false
    }

    // The OS handles .local multicast. No raw UDP socket, service browsing,
    // user-provided hostname or DNS suffix search.
    private static func lookup(_ name: String) -> [String] {
        var hints = addrinfo()
        hints.ai_family = AF_INET
        hints.ai_socktype = SOCK_STREAM
        var head: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(name + ".", nil, &hints, &head) == 0, let head else { return [] }
        defer { freeaddrinfo(head) }
        var hosts = [String]()
        var node: UnsafeMutablePointer<addrinfo>? = head
        while let item = node?.pointee, hosts.count < 8 {
            node = item.ai_next
            var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            if getnameinfo(item.ai_addr, item.ai_addrlen, &buffer, socklen_t(buffer.count), nil, 0, NI_NUMERICHOST) == 0 {
                hosts.append(String(cString: buffer))
            }
        }
        return hosts
    }

    // First preference is the original address or a recent authenticated
    // address still on this LAN. A direct connection never waits for mDNS.
    func resolve(last: String? = nil,
                 lookup: @escaping (String) -> [String] = Self.lookup,
                 local: @escaping (String) -> Bool = Self.local,
                 probe: @escaping A2aRouteRace.Probe = A2aRouteRace.probe) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            let race = A2aRouteRace(pin: pin, port: port, probe: probe, result: continuation)
            race.queue.async {
                if let last, local(last) { race.start(last) }
                race.start(host)
                race.queue.asyncAfter(deadline: .now() + .milliseconds(200)) {
                    guard !race.finished else { return }
                    DispatchQueue.global(qos: .userInitiated).async {
                        let candidates = lookup(name).filter(local)
                        race.queue.async {
                            for ip in candidates.prefix(8) { race.start(ip) }
                            race.lookupFinished()
                        }
                    }
                }
                race.queue.asyncAfter(deadline: .now() + .seconds(5)) { race.finish(nil) }
            }
        }
    }
}

// All mutable state, including network callbacks, lives on one serial queue.
// Late DNS answers or probe completions cannot change a settled route.
final class A2aRouteRace: @unchecked Sendable {
    enum Result { case verified, mismatch, unreachable }
    typealias Probe = (String, UInt16, String, DispatchQueue, @escaping (Result) -> Void) -> () -> Void
    let queue = DispatchQueue(label: "flybots.a2a.route")
    private let pin: String
    private let port: UInt16
    private let begin: Probe
    private var result: CheckedContinuation<String, Error>?
    private var tried = Set<String>()
    private var cancel = [() -> Void]()
    private var pending = 1  // multicast lookup
    private var rejected = false
    var finished: Bool { result == nil }

    init(pin: String, port: UInt16, probe: @escaping Probe, result: CheckedContinuation<String, Error>) {
        self.pin = pin
        self.port = port
        self.begin = probe
        self.result = result
    }

    func start(_ host: String) {
        guard !finished, tried.insert(host).inserted else { return }
        pending += 1
        let stop = begin(host, port, pin, queue) { [weak self] outcome in
            guard let self, !self.finished else { return }
            self.rejected = self.rejected || outcome == .mismatch
            self.pending -= 1
            if outcome == .verified { self.finish(host) }
            else if self.pending == 0 { self.finish(nil) }
        }
        cancel.append(stop)
    }

    func lookupFinished() {
        pending -= 1
        if pending == 0 { finish(nil) }
    }

    func finish(_ host: String?) {
        guard let result else { return }
        self.result = nil
        for stop in cancel { stop() }
        cancel.removeAll()
        if let host { result.resume(returning: host) }
        else if rejected {
            result.resume(throwing: QcaFailure(code: "pin_mismatch",
                message: "The Agent certificate did not match. Confirm the connection with its owner and scan it again.", status: 0))
        } else {
            result.resume(throwing: QcaFailure(code: "unavailable",
                message: "The Agent could not be reached. Check Local Network access and Wi-Fi, or ask its owner for a current connection.", status: 0))
        }
    }

    static func probe(_ host: String, _ port: UInt16, _ pin: String, _ queue: DispatchQueue,
                      _ done: @escaping (Result) -> Void) -> () -> Void {
        let tls = NWProtocolTLS.Options()
        // A resumed TLS session may omit the leaf and verify callback.
        // Require a fresh proof even if the IP had a recent connection.
        sec_protocol_options_set_tls_resumption_enabled(tls.securityProtocolOptions, false)
        sec_protocol_options_set_tls_tickets_enabled(tls.securityProtocolOptions, false)
        var matched = false
        var reported = false
        let report: (Result) -> Void = { result in
            guard !reported else { return }
            reported = true
            done(result)
        }
        sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, trust, verify in
            let chain = SecTrustCopyCertificateChain(sec_trust_copy_ref(trust).takeRetainedValue()) as? [SecCertificate]
            matched = chain?.first.map { A2aPin.matches(certificateDER: SecCertificateCopyData($0) as Data, pin: pin) } ?? false
            verify(matched)
            // A rejected challenge may enter .waiting instead of .failed.
            // Record the actual reason on this queue before the deadline.
            if !matched { report(.mismatch) }
        }, queue)
        let connection = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: port)!,
                                      using: NWParameters(tls: tls))
        connection.stateUpdateHandler = { [weak connection] state in
            switch state {
            case .ready: report(matched ? .verified : .mismatch)
            case .failed: report(.unreachable)
            default: return
            }
            connection?.stateUpdateHandler = nil
            connection?.cancel()
        }
        connection.start(queue: queue)
        return { connection.cancel() }
    }
}
