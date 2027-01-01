import SwiftUI

struct AccountEntry: View {
    @ObservedObject var session: AppleSession
    @State private var email = ""
    @State private var password = ""
    @State private var failure: String?

    var body: some View {
        ScrollView {
            Surface {
                VStack(alignment: .leading, spacing: 18) {
                    Label("함께 연습하기", systemImage: "person.3").font(.title2.bold())
                    Text("그룹에서 곡과 악보를 공유하고 온라인 합주를 시작하세요. 이 기기의 개인 자료는 직접 공유하기 전까지 기기에만 남습니다.")
                        .foregroundStyle(.secondary)
                    if session.usesSSO {
                        Button { session.openLogin() } label: {
                            Label("Bonifacio로 로그인", systemImage: "person.badge.key")
                                .frame(maxWidth: .infinity)
                        }.buttonStyle(ActionStyle(primary: true)).disabled(session.busy)
                        Text("bonifacio.work에서 계정을 확인합니다. 앱을 종료하면 이 기기의 연결을 닫습니다.")
                            .font(.callout).foregroundStyle(.secondary)
                    } else if session.invalidLocalOrigin {
                        Text("개발 서버 설정을 확인하세요. 로컬 호스트나 별도의 HTTPS 주소가 필요합니다.").foregroundStyle(.red)
                    } else {
                        Caption("개발 서버 · \(session.appBaseURL.absoluteString)")
                        TextField("이메일", text: $email).textContentType(.username).autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never).keyboardType(.emailAddress)
                            #endif
                            .inputStyle()
                        SecureField("비밀번호", text: $password).textContentType(.password).inputStyle()
                        Button {
                            let secret = password
                            password = ""
                            failure = nil
                            Task {
                                do { try await session.localLogin(email: email, password: secret) }
                                catch { failure = error.localizedDescription }
                            }
                        } label: { Text("개발 계정 로그인").frame(maxWidth: .infinity) }
                            .buttonStyle(ActionStyle(primary: true)).disabled(session.busy || email.isEmpty || password.isEmpty)
                    }
                    if session.busy { ProgressView() }
                    if let failure { Text(failure).foregroundStyle(.red) }
                }
            }.frame(maxWidth: 560).readingWidth()
        }
    }
}

struct LoginWindow: View {
    @ObservedObject var portal: CentralSession
    @ObservedObject var session: AppleSession
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("bonifacio.work", systemImage: "lock.fill").font(.headline)
                Spacer()
                Button("취소") { session.cancelLogin() }.buttonStyle(ActionStyle())
            }.padding(12)
            Divider()
            if let problem = portal.problem {
                VStack(spacing: 16) {
                    Text(problem)
                    Button("다시 시도") { portal.open() }.buttonStyle(ActionStyle(primary: true))
                }.padding()
            }
            CentralPortal(browser: portal)
                .overlay { if portal.waiting || session.busy { ProgressView().padding(16).background(.regularMaterial, in: Capsule()) } }
        }
        #if os(macOS)
        .frame(minWidth: 420, idealWidth: 560, minHeight: 480, idealHeight: 680)
        #endif
        .interactiveDismissDisabled()
    }
}

struct CloudView: View {
    @ObservedObject var studio: Studio
    @ObservedObject var session: AppleSession
    @ObservedObject var room: ServerRoom
    @StateObject private var book: CloudBook
    @State private var form: CloudMutation?
    @State private var draft: Piece?
    @State private var expected = 0
    @Binding var online: Bool
    @State private var materials = false
    @State private var materialsBusy = false
    @State private var confirmLogout = false
    @Environment(\.scenePhase) private var phase
    @State private var listening = false
    @State private var previewID: UUID?

    init(studio: Studio, session: AppleSession, room: ServerRoom, online: Binding<Bool>) {
        _online = online
        self.studio = studio
        self.session = session
        self.room = room
        _book = StateObject(wrappedValue: CloudBook(session))
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                if book.path.group != nil {
                    GlyphButton("뒤로", "chevron.left") {
                        if materials { materials = false }
                        else { endPreview(); book.back() }
                    }.disabled(book.saving || materialsBusy)
                }
                VStack(alignment: .leading) {
                    Text(book.work?.title ?? book.project?.name ?? book.group?.name ?? session.account?.displayName ?? "내 그룹")
                        .font(.headline).lineLimit(1)
                    if let last = book.lastSync {
                        Text("동기화 " + last.formatted(date: .omitted, time: .standard))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if book.loading { ProgressView().controlSize(.small) }
                if !materials {
                    GlyphButton("새로고침", "arrow.clockwise") { Task { await book.sync() } }.disabled(book.loading)
                }
                if book.path.group == nil {
                    GlyphButton("로그아웃", "rectangle.portrait.and.arrow.right") { confirmLogout = true }
                }
            }.padding(.horizontal, 16).padding(.vertical, 5)
            if let fault = book.fault {
                Text(fault).foregroundStyle(.red).font(.callout).padding(.horizontal)
            }
            if materials, let song = book.work {
                SharedMaterialsView(studio: studio, session: session, repertoireID: song.id,
                                    title: song.title, canManage: book.group?.manages == true)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if let group = book.group {
                            if let project = book.project {
                                if let song = book.work { work(song, group: group) }
                                else if book.path.work == nil { projectContent(project, group: group) }
                            } else if book.path.project == nil { groupContent(group) }
                        } else if book.path.group == nil {
                            list
                        }
                    }.readingWidth()
                }
            }
        }
        .onPreferenceChange(SharedMaterialsBusyKey.self) {
            materialsBusy = $0
            studio.sharedWritePending = $0
        }
        .onChange(of: studio.playing?.id) { _, run in
            if listening && previewID != run { listening = false; previewID = nil }
        }
        .task(id: book.path) {
            while !Task.isCancelled {
                if phase == .active && form == nil && draft == nil { await book.sync() }
                do { try await Task.sleep(for: .seconds(12)) } catch { return }
            }
        }
        .onChange(of: phase) { _, value in if value == .active && form == nil && draft == nil { Task { await book.sync() } } }
        .onChange(of: book.path) { _, _ in materials = false; endPreview() }
        .onDisappear { endPreview(); studio.sharedWritePending = false }
        .sheet(item: $form) { edit in CloudForm(book: book, edit: edit) }
        .sheet(item: $draft) { candidate in
            if let song = book.work {
                PieceEditor(studio: studio, draft: candidate, remoteSave: { piece in
                    try await book.publish(piece, for: song.id, expected: expected)
                })
            }
        }
        .confirmationDialog("이 기기의 서버 연결을 닫을까요?", isPresented: $confirmLogout, titleVisibility: .visible) {
            Button("로그아웃", role: .destructive) {
                room.leave()
                endPreview()
                Task { await session.logout() }
            }
        }
    }

    private func endPreview() {
        if let previewID, studio.playing?.id == previewID { studio.stop() }
        previewID = nil
        listening = false
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Caption("내 그룹", "person.3")
                Spacer()
                Button("새 그룹") { form = .init(title: "새 그룹", route: "/groups", method: "POST",
                                                fields: ["name":"","description":""]) }.buttonStyle(ActionStyle(primary: true))
            }
            if book.groups.isEmpty && !book.loading && book.fault == nil {
                ContentUnavailableView("참여한 그룹이 없습니다", systemImage: "person.3",
                    description: Text("그룹을 만들거나 그룹 소유자에게 내 계정의 이메일을 알려주세요."))
            }
            ForEach(book.groups) { group in
                openRow(group.name, role(group.myRole) + " · " + group.description, icon: "person.3") {
                    book.go(.init(group: group.id))
                }
            }
        }
    }

    func openRow(_ name: String, _ detail: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Surface {
                HStack(spacing: 14) {
                    Image(systemName: icon).font(.title3).foregroundStyle(.tint)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(name).font(.headline)
                        if !detail.isEmpty { Text(detail).foregroundStyle(.secondary).lineLimit(2) }
                    }
                    Spacer()
                    Image(systemName: "chevron.right").foregroundStyle(.secondary)
                }.contentShape(Rectangle())
            }
        }.buttonStyle(.plain)
    }

    func role(_ value: String) -> String { value == "owner" ? "소유자" : value == "leader" ? "리더" : "단원" }

    func groupContent(_ group: RemoteGroup) -> some View {
        let route = "/groups/" + group.id
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Caption("프로젝트", "folder")
                Spacer()
                if group.manages {
                    Button("새 프로젝트") { form = .init(title: "새 프로젝트", route: route + "/projects",
                        method: "POST", fields: ["name":"","description":""]) }.buttonStyle(ActionStyle())
                }
                Menu {
                    if group.owner {
                        Button("그룹 편집") { form = .init(title: "그룹 편집", route: route, method: "PATCH",
                                                   fields: ["name":group.name,"description":group.description]) }
                        Button("그룹 삭제", role: .destructive) { remove(group.name, route, "그룹에 속한 모든 곡과 악보, 연습 기록도 삭제됩니다.") }
                    } else {
                        Button("그룹 나가기", role: .destructive) {
                            remove(group.name, route + "/membership", "그룹의 자료에 접근할 수 없게 됩니다.", title: "그룹 나가기")
                        }
                    }
                } label: { Image(systemName: "ellipsis.circle").frame(width: 48, height: 48) }
                    .fixedSize().accessibilityLabel("그룹 관리")
            }
            if book.projects.isEmpty { Text("프로젝트가 없습니다.").foregroundStyle(.secondary) }
            ForEach(book.projects) { item in
                openRow(item.name, item.description, icon: "folder") {
                    book.go(.init(group: group.id, project: item.id))
                }
            }
            Divider()
            HStack {
                Caption("연주자 \(book.members.count)명", "person.2")
                Spacer()
                if group.owner {
                    Button("단원 추가") { form = .init(title: "등록된 계정 추가", route: route + "/members",
                        method: "POST", fields: ["email":"","role":"member"]) }.buttonStyle(ActionStyle())
                }
            }
            ForEach(book.members) { player in
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(player.displayName + " · " + role(player.role)).fontWeight(.medium)
                        Text(player.email).font(.callout).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if group.owner && player.role != "owner" { memberMenu(player, group: group) }
                }.frame(minHeight: 48)
            }
        }
    }

    func memberMenu(_ player: RemotePlayer, group: RemoteGroup) -> some View {
        let url = "/groups/\(group.id)/members/\(player.id)"
        return Menu {
            Button("역할 변경") {
                form = .init(title: player.displayName + " 역할 변경", route: url, method: "PATCH", fields: ["role":player.role])
            }
            Button("소유권 이전") {
                form = .init(title: "소유권 이전", route: "/groups/\(group.id)/ownership", method: "POST",
                             fields: ["newOwnerId":player.id],
                             consequence: "\(player.displayName) 님이 그룹 소유자가 되고 내 역할은 리더로 바뀝니다.")
            }
            Button("내보내기", role: .destructive) {
                form = .init(title: "단원 내보내기", route: url, method: "DELETE",
                             consequence: "\(player.displayName) 님이 이 그룹에 접근할 수 없게 됩니다.")
            }
        } label: { Image(systemName: "ellipsis.circle").frame(width: 48, height: 48) }
            .fixedSize().accessibilityLabel(player.displayName + " 관리")
    }

    func remove(_ name: String, _ route: String, _ note: String, title: String = "삭제") {
        form = .init(title: title, route: route, method: "DELETE", consequence: "‘\(name)’\n\(note)", exits: true)
    }

    func projectContent(_ project: RemoteProject, group: RemoteGroup) -> some View {
        let url = "/projects/" + project.id
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Caption("곡", "music.note")
                Spacer()
                if group.manages {
                    Button("새 곡") { form = .init(title: "새 곡", route: url + "/repertoire", method: "POST",
                                                   fields: ["title":"","composer":"","notes":""]) }.buttonStyle(ActionStyle(primary: true))
                    Menu {
                        Button("프로젝트 편집") { form = .init(title:"프로젝트 편집", route:url, method:"PATCH",
                                                       fields:["name":project.name,"description":project.description]) }
                        Button("삭제", role: .destructive) { remove(project.name, url, "모든 하위 곡과 악보, 연습 기록이 함께 삭제됩니다.") }
                    } label: { Image(systemName: "ellipsis.circle").frame(width: 48, height: 48) }
                        .fixedSize().accessibilityLabel("프로젝트 관리")
                }
            }
            if book.works.isEmpty { Text("아직 등록한 곡이 없습니다.").foregroundStyle(.secondary) }
            ForEach(book.works) { song in
                openRow(song.title, "\(song.composer)  ·  악보 \(song.scoreCount)개  ·  할 일 \(song.openTodoCount)개", icon: "music.note") {
                    book.go(.init(group: group.id, project: project.id, work: song.id))
                }
            }
        }
    }

    func work(_ song: RemoteWork, group: RemoteGroup) -> some View {
        let route = "/repertoire/" + song.id
        return VStack(alignment: .leading, spacing: 16) {
            if !song.composer.isEmpty { Text(song.composer).font(.headline) }
            if !song.notes.isEmpty { Text(song.notes).textSelection(.enabled) }
            openRow("악보와 연습 기록", "악보 \(song.scoreCount)개 · 필기 · 연습 일지 · 남은 할 일 \(song.openTodoCount)개",
                    icon: "music.note.list") { materials = true }
            Surface {
                VStack(alignment: .leading, spacing: 12) {
                    Caption("합주 템포맵", "metronome")
                    if let chart = book.chart {
                        Text("버전 \(chart.revision)").font(.title3.bold())
                        Button { preview(song, chart) } label: {
                            Label(listening ? "미리 듣는 중" : "미리 듣기", systemImage: "play.fill")
                                .frame(maxWidth: .infinity)
                        }.buttonStyle(ActionStyle()).disabled(listening || studio.locked || studio.preparing || studio.playing != nil)
                        if group.manages {
                            Button {
                                Task { await room.create(repertoireID: song.id, revision: chart.revision) }
                            } label: {
                                Label("이 버전으로 합주방 열기", systemImage: "person.2.wave.2")
                                    .frame(maxWidth: .infinity)
                            }.buttonStyle(ActionStyle(primary: true)).disabled(studio.locked || room.active || book.saving)
                        } else {
                            Button("초대로 합주에 참여") { studio.space = .band; online = true }
                                .buttonStyle(ActionStyle()).disabled(studio.locked)
                        }
                    } else {
                        Text(group.manages ? "템포맵을 등록하면 온라인 합주방을 열 수 있습니다." :
                             "소유자나 리더가 템포맵을 등록하면 함께 연습할 수 있습니다.").foregroundStyle(.secondary)
                    }
                    if group.manages {
                        Divider()
                        Button(book.chart == nil ? "템포맵 만들기" : "현재 버전 편집") {
                            expected = book.chart?.revision ?? 0
                            draft = Piece(title: song.title, imported: book.chart?.text)
                        }.buttonStyle(ActionStyle()).disabled(book.saving)
                        if !studio.library.pieces.isEmpty {
                            Menu {
                                ForEach(studio.library.pieces) { piece in
                                    Button(piece.title) {
                                        expected = book.chart?.revision ?? 0
                                        draft = piece
                                    }
                                }
                            } label: {
                                Label("기기 보관함에서 선택", systemImage: "square.and.arrow.up").frame(minHeight: 48)
                            }.disabled(book.saving)
                            Text("선택한 템포맵을 확인하고 저장하면 이 곡의 새 버전으로 공유합니다. 개인 악보와 일지는 올리지 않습니다.")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if group.manages {
                Button("곡 정보 편집") {
                    form = .init(title: "곡 정보 편집", route: route, method: "PATCH",
                                 fields: ["title":song.title,"composer":song.composer,"notes":song.notes])
                }.buttonStyle(ActionStyle())
                Button("곡 삭제", role: .destructive) {
                    remove(song.title, route, "이 곡과 연결된 악보, 템포맵, 연습 기록을 함께 삭제합니다.")
                }.buttonStyle(ActionStyle(danger: true))
            }
        }
    }

    private func preview(_ song: RemoteWork, _ chart: RemoteChart) {
        guard !listening else { return }
        let token = UUID()
        let generation = session.generation
        previewID = token
        listening = true
        Task {
            defer { if previewID == token { listening = false; previewID = nil } }
            do {
                let plan = try await Task.detached { try ScoreClock.compile(chart.text) }.value
                guard previewID == token, generation == session.generation, book.work?.id == song.id,
                      chart == book.chart, !studio.locked, !studio.preparing, studio.playing == nil else { return }
                studio.play(plan, title: song.title)
                previewID = studio.playing?.id
                listening = studio.playing != nil
            } catch {
                if previewID == token { book.fault = error.localizedDescription }
            }
        }
    }
}

private struct CloudForm: View {
    @ObservedObject var book: CloudBook
    @State var edit: CloudMutation
    @Environment(\.dismiss) private var dismiss
    @State private var errorText: String?
    @State private var submitting = false
    private let labels = ["name":"이름", "title":"곡 이름", "description":"설명", "email":"이메일",
                          "composer":"작곡가", "notes":"연습 메모"]
    private var invalid: Bool {
        ["name","title","email"].contains { edit.fields[$0]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true }
    }
    private func input(_ key: String) -> Binding<String> {
        Binding(get: { edit.fields[key] ?? "" }, set: { edit.fields[key] = $0 })
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(edit.title).font(.title2.bold())
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let warning = edit.consequence { Text(warning).fixedSize(horizontal: false, vertical: true) }
                    ForEach(["name","title","email","composer","description","notes"], id: \.self) { key in
                        if edit.fields[key] != nil, let title = labels[key] {
                            Text(title).font(.headline)
                            TextField(title, text: input(key), axis: key == "notes" || key == "description" ? .vertical : .horizontal)
                                .autocorrectionDisabled().inputStyle()
                        }
                    }
                    if edit.fields["role"] != nil {
                        Picker("역할", selection: input("role")) {
                            Text("단원").tag("member")
                            Text("리더").tag("leader")
                        }.frame(minHeight: 48)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).disabled(submitting)
            }
            if let errorText { Text(errorText).foregroundStyle(.red) }
            HStack {
                Button("취소") { dismiss() }.buttonStyle(ActionStyle())
                Spacer()
                if submitting { ProgressView() }
                Button(edit.consequence == nil ? "저장" : edit.title) {
                    submitting = true
                    errorText = nil
                    Task {
                        defer { submitting = false }
                        do {
                            var change = edit
                            change.fields = change.fields.mapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            try await book.commit(change)
                            dismiss()
                        } catch { errorText = error.localizedDescription }
                    }
                }.buttonStyle(ActionStyle(primary: edit.consequence == nil, danger: edit.consequence != nil))
                    .disabled(invalid || book.saving)
            }.disabled(submitting)
        }.padding(20)
        #if os(macOS)
        .frame(minWidth: 380, idealWidth: 460, minHeight: 310, idealHeight: 490)
        #endif
        .interactiveDismissDisabled()
    }
}
