import SwiftUI
import MultipeerConnectivity

struct BandView: View {
    @ObservedObject var studio: Studio
    @EnvironmentObject private var room: Ensemble

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if room.mode == .idle {
                    Surface {
                        VStack(alignment: .leading, spacing: 16) {
                            Label("근거리 합주", systemImage: "person.2.wave.2").font(.title2.bold())
                            Text("같은 네트워크에서 이 앱을 사용하는 연주자와 박을 맞춥니다. 리더는 참여 요청의 번호를 확인한 뒤 승인하세요.")
                                .foregroundStyle(.secondary)
                            Text("연습할 곡의 제목과 템포맵 또는 자유 연습 박자 설정만 공유합니다. 악보와 일지는 기기에 남습니다.")
                                .font(.callout).foregroundStyle(.secondary)
                            if let song = studio.piece {
                                Button { Task { await room.lead(piece: true) } } label: {
                                    Text("‘\(song.title)’ 합주 열기").frame(maxWidth: .infinity)
                                }.buttonStyle(ActionStyle(primary: true))
                            }
                            Button { Task { await room.lead(piece: false) } } label: {
                                Text("자유 연습 열기 · \(studio.meter.bpm) BPM").frame(maxWidth: .infinity)
                            }.buttonStyle(ActionStyle(primary: studio.piece == nil))
                            Button { room.browse() } label: {
                                Label("주변 합주 찾기", systemImage: "magnifyingglass").frame(maxWidth: .infinity)
                            }.buttonStyle(ActionStyle())
                        }.disabled(room.preparing)
                    }
                } else {
                    HStack {
                        Caption("내 번호 · \(room.myName)")
                        Spacer()
                        Button("나가기") { room.leave() }.buttonStyle(ActionStyle(danger: true))
                    }
                    if room.mode == .browsing || room.mode == .joining {
                        Surface {
                            VStack(alignment: .leading, spacing: 14) {
                                Label(room.mode == .browsing ? "연결할 리더 선택" : "리더 승인 대기 중", systemImage: "antenna.radiowaves.left.and.right")
                                if room.nearby.isEmpty || room.mode == .joining { ProgressView() }
                                if room.mode == .browsing {
                                    ForEach(room.nearby, id: \.self) { peer in
                                        Button(peer.displayName + " 참여 요청") { room.join(peer) }.buttonStyle(ActionStyle())
                                    }
                                }
                            }
                        }
                    } else {
                        Surface {
                            VStack(alignment: .leading, spacing: 16) {
                                Text(room.score?.title ?? "연습 설정 받는 중").font(.title2.bold())
                                if let run = studio.playing {
                                    TimelineView(.animation(minimumInterval: 0.08)) { _ in
                                        if run.elapsed < 0 { Text("시작까지 \(Int(ceil(-run.elapsed)))초").font(.title3) }
                                    }
                                    BeatStrip(studio: studio)
                                }
                                if room.mode == .leading {
                                    if let guest = room.invitedBy {
                                        Text("\(guest.displayName) 님이 참여를 요청했습니다.")
                                        HStack {
                                            Button("거절") { room.accept(false) }.buttonStyle(ActionStyle())
                                            Button("승인") { room.accept(true) }.buttonStyle(ActionStyle(primary: true))
                                        }
                                    }
                                    if room.peers.isEmpty { Text("단원이 내 번호를 찾아 참여하도록 알려 주세요.").foregroundStyle(.secondary) }
                                    ForEach(room.peers, id: \.self) { peer in
                                        LabeledContent(peer.displayName, value: room.ready.contains(peer) ? "준비 완료" : "대기 중")
                                    }
                                    Button {
                                        if studio.playing != nil { room.stop() } else { room.start() }
                                    } label: {
                                        Text(studio.playing != nil ? "모두 정지" : "함께 시작").frame(maxWidth: .infinity)
                                    }.buttonStyle(ActionStyle(primary: true)).disabled(studio.playing == nil && !room.canStart)
                                } else if room.disconnected {
                                    Text("연결이 끊겼습니다. 나가면 이 기기의 연주를 멈춥니다. 다시 참여해 주세요.")
                                } else {
                                    if let best = room.clock.best {
                                        Text("왕복 시간 \(Int((best.roundTrip * 1000).rounded())) ms").monospacedDigit()
                                    }
                                    Button { room.setReady(!room.armed) } label: {
                                        Text(!room.synchronized ? "시계 맞추는 중" : room.armed ? "준비 취소" : "준비 완료")
                                            .frame(maxWidth: .infinity)
                                    }.buttonStyle(ActionStyle(primary: true))
                                        .disabled(!room.prepared || !room.synchronized || studio.playing != nil)
                                }
                                VolumeSlider(studio: studio)
                            }
                        }
                    }
                }
            }.readingWidth()
        }
    }
}
