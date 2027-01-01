import SwiftUI

struct ServerRoomView: View {
    @ObservedObject var studio: Studio
    @ObservedObject var room: ServerRoom
    @State private var invitation = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Label("온라인 합주", systemImage: "network").font(.title2.bold())
                    Spacer()
                    if room.active {
                        Button("나가기") { room.leave() }.buttonStyle(ActionStyle(danger: true))
                    }
                }
                if !room.active {
                    Surface {
                        VStack(alignment: .leading, spacing: 14) {
                            Text("그룹에서 곡과 템포맵 버전을 선택해 방을 열거나 단원이 보낸 초대로 참여하세요.")
                            TextField("초대 주소 또는 방 코드", text: $invitation)
                                .autocorrectionDisabled().inputStyle()
                                .onSubmit { join() }
                            Button(action: join) {
                                Label("합주방 참여", systemImage: "person.2.fill").frame(maxWidth: .infinity)
                            }.buttonStyle(ActionStyle(primary: true))
                                .disabled(invitation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                } else if let info = room.info {
                    performance(info)
                    if room.joined { participants }
                    Surface {
                        VStack(alignment: .leading, spacing: 12) {
                            Caption("방 코드", "link")
                            Text(info.roomId).font(.callout.monospaced()).textSelection(.enabled)
                            if let url = room.inviteURL {
                                ShareLink(item: url) {
                                    Label("초대 주소 공유", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                                }.buttonStyle(ActionStyle())
                                Text("같은 그룹의 단원만 참여할 수 있습니다. 나가면 이 기기에서만 연주가 멈춥니다.")
                                    .font(.callout).foregroundStyle(.secondary)
                            }
                        }
                    }
                } else {
                    ProgressView("합주방과 고정된 템포맵을 불러오는 중").frame(maxWidth: .infinity)
                }
            }.readingWidth()
        }
    }

    private func join() {
        let code = invitation
        Task {
            await room.join(roomID: code)
            if room.active { invitation = "" }
        }
    }

    private func performance(_ info: RoomInfo) -> some View {
        Surface {
            VStack(alignment: .leading, spacing: 14) {
                Text([info.groupName, info.projectName].compactMap { $0 }.joined(separator: " · "))
                    .foregroundStyle(.secondary)
                Text(info.repertoireTitle ?? "합주곡").font(.title2.bold())
                Caption("템포맵 \(info.tempoMapRevision)판 · \(room.measures)마디")
                if let revision = room.newerRevision {
                    Text("\(revision)판이 저장되었습니다. 이 방에서는 계속 \(info.tempoMapRevision)판을 사용합니다.")
                        .font(.callout)
                }
                if let notice = room.notice {
                    Label(notice, systemImage: "exclamationmark.circle").font(.callout)
                }
                if !room.joined {
                    ProgressView("서버에 연결하는 중")
                } else if let rtt = room.clock.roundTrip {
                    Caption("왕복 \(Int((rtt * 1000).rounded())) ms" + (room.clock.deferred ? " · 시계 보정 보류" : ""),
                            "clock")
                } else { ProgressView("시계를 맞추는 중") }

                if let run = studio.playing {
                    TimelineView(.animation(minimumInterval: 0.1)) { _ in
                        if run.elapsed < 0 {
                            Text("\(Int(ceil(-run.elapsed)))초 뒤 합류").font(.headline.monospacedDigit())
                        } else {
                            let pulse = run.plan.location(run.elapsed).pulse
                            Text("\(pulse.pass)회차 · \(pulse.measure)마디").font(.headline.monospacedDigit())
                        }
                    }
                    BeatStrip(studio: studio)
                } else if room.running {
                    Text("합주 진행 중 · 준비하면 다음 마디에 합류합니다.")
                } else if room.joined {
                    Text(room.transport?.status == .stopped ? "연주 정지" : "시작 대기 중")
                }
                if room.controls && room.running {
                    Button(action: room.stop) {
                        Label("모두 정지", systemImage: "stop.fill").frame(maxWidth: .infinity)
                    }.buttonStyle(ActionStyle(danger: true)).disabled(!room.canStop)
                }
                if room.joined {
                    if room.pendingReady != nil || room.pendingTransport != nil { ProgressView("서버 확인 중") }
                    Button { room.setReady(!room.ready) } label: {
                        Text(room.ready ? "준비 취소" : room.running ? "연주에 합류" : "준비 완료")
                            .frame(maxWidth: .infinity)
                    }.buttonStyle(ActionStyle(primary: !room.ready)).disabled(!room.canAct)
                    if room.controls { controls(info) }
                }
                VolumeSlider(studio: studio)
            }
        }
    }

    private func controls(_ info: RoomInfo) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Divider()
            Caption("진행 설정 · \(Double(info.leadTimeMs) / 1000)초 뒤 시작", "music.note")
            Text("시작 마디 · 총 \(room.measures)마디")
            HStack(spacing: 8) {
                GlyphButton("시작 마디 줄이기", "minus") { room.measure -= 1 }
                    .buttonRepeatBehavior(.enabled).disabled(room.measure <= 1)
                TextField("마디 번호", value: $room.measure, format: .number.grouping(.never))
                    .inputStyle().multilineTextAlignment(.center).monospacedDigit()
                    .accessibilityLabel("시작 마디")
                    .onChange(of: room.measure) { _, _ in room.pass = 1 }
                    #if os(iOS)
                    .keyboardType(.numberPad)
                    #endif
                GlyphButton("시작 마디 늘리기", "plus") { room.measure += 1 }
                    .buttonRepeatBehavior(.enabled).disabled(room.measure >= room.measures)
            }
            if room.passes > 1 {
                Counter(label: "반복 차수", value: $room.pass, bounds: 1...room.passes)
            } else if room.passes == 0 {
                Text("연주 순서에 없는 마디입니다. 다른 마디를 선택하세요.").font(.callout)
            }
            if !room.running {
                Toggle("예비박", isOn: $room.countIn).toggleStyle(.switch).frame(minHeight: 48)
            }
            Button(action: room.startOrSeek) {
                Label(room.running ? "모두 이 마디로 이동" : "함께 시작", systemImage: "play.fill")
                    .frame(maxWidth: .infinity)
            }.buttonStyle(ActionStyle(primary: true)).disabled(!room.canAct || room.passes == 0)
        }
    }

    private var participants: some View {
        Surface {
            VStack(alignment: .leading, spacing: 12) {
                Text("준비 \(room.roster.filter(\.ready).count)/\(room.roster.count)명").font(.headline)
                ForEach(room.roster) { person in
                    Divider()
                    VStack(alignment: .leading, spacing: 6) {
                        Text(person.displayName + (person.id == room.me?.id ? " (나)" : "")).fontWeight(.semibold)
                        Text(details(person)).font(.callout).foregroundStyle(.secondary)
                    }.accessibilityElement(children: .combine)
                }
            }
        }
    }

    private func details(_ member: RoomMember) -> String {
        var parts = [member.role.title, member.ready ? "준비 완료" : "준비 중"]
        if let ms = member.rttMs, (0...120000).contains(ms) { parts.append("\(Int(ms.rounded())) ms") }
        if member.bluetooth { parts.append("블루투스") }
        if member.calibrated { parts.append("출력 보정") }
        if let version = room.stoppedVersion {
            parts.append(member.stoppedVersion == version ? "정지 수신" : "수신 미확인")
        }
        return parts.joined(separator: " · ")
    }
}
