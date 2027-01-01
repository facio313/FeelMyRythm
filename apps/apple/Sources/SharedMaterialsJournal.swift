import SwiftUI

struct MaterialJournal: View {
    @ObservedObject var store: SharedMaterialsStore
    let tasks: Bool
    @State private var edit: Entry?
    @State private var removal: Entry?

    struct Entry: Identifiable {
        let id = UUID()
        var log: MaterialLog?
        var todo: MaterialTodo?
        var tasks = false
        var expectedTodos: [String: String] = [:]

        var content: String { todo?.content ?? log?.content ?? "" }

        func delete() throws -> (String, Data) {
            if let log {
                let body: [String: Any] = ["expectedUpdatedAt": log.updatedAt, "expectedTodos": expectedTodos]
                return ("/logs/\(log.id)", try JSONSerialization.data(withJSONObject: body))
            }
            guard let todo else { throw RehearsalError("삭제하려는 항목을 다시 확인하세요.") }
            return ("/todos/\(todo.id)", try JSONEncoder().encode(["expectedUpdatedAt": todo.updatedAt]))
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                HStack {
                    Caption(tasks ? "남은 할 일 \(store.todos.filter { !$0.done }.count)개" : "전체 일지 \(store.logs.count)개")
                    Spacer()
                    Button(tasks ? "할 일 추가" : "일지 쓰기") { edit = Entry(tasks: tasks) }
                        .buttonStyle(ActionStyle(primary: true)).disabled(!store.writable)
                }
                if tasks {
                    ForEach(store.todos) { item in todoRow(item) }
                } else {
                    ForEach(store.logs) { item in logRow(item) }
                }
                if tasks ? store.todos.isEmpty : store.logs.isEmpty {
                    ContentUnavailableView(tasks ? "할 일이 없습니다" : "첫 연습을 기록해 보세요",
                                           systemImage: tasks ? "checklist" : "pencil.and.list.clipboard")
                }
            }.frame(maxWidth: 860).frame(maxWidth: .infinity).padding(.vertical, 8)
        }
        .sheet(item: $edit) { entry in JournalEditor(store: store, entry: entry) }
        .confirmationDialog("그룹에서 삭제할까요?", isPresented: Binding(get: { removal != nil },
                            set: { if !$0 { removal = nil } }), titleVisibility: .visible, presenting: removal) { entry in
            Button("삭제", role: .destructive) {
                Task {
                    await store.save {
                        let (path, body) = try entry.delete()
                        _ = try await store.request("DELETE", path, body: body)
                    }
                }
            }
        } message: { entry in
            if entry.expectedTodos.isEmpty { Text(entry.content) }
            else { Text("이 일지와 연결된 할 일 \(entry.expectedTodos.count)개도 함께 삭제됩니다.") }
        }
    }

    func logRow(_ item: MaterialLog) -> some View {
        let linked = store.todos.filter { $0.practiceLogId == item.id }
        let entry = Entry(log: item, expectedTodos: linked.reduce(into: [:]) { $0[$1.id] = $1.updatedAt })
        return Surface(padding: 12) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Caption(item.authorName + " · " + item.updatedLabel, "person.circle")
                    Spacer()
                    if store.canManage || item.authorId == store.userID { actions(entry, delete: true) }
                }
                Text(item.content).textSelection(.enabled)
                if !item.anchors.isEmpty {
                    Text(item.anchors.compactMap { anchor in
                        anchor.measureNumber.map { "\($0)마디" } ?? anchor.page.map { "\($0)쪽" }
                    }.joined(separator: " · ")).foregroundStyle(.secondary)
                }
                ForEach(linked) { task in
                    Label(task.content, systemImage: task.done ? "checkmark.circle.fill" : "circle")
                        .font(.callout).foregroundStyle(.secondary)
                }
            }
        }
    }

    func todoRow(_ item: MaterialTodo) -> some View {
        let editable = item.canEdit(store.userID, manager: store.canManage)
        let entry = Entry(todo: item, tasks: true)
        return Surface(padding: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    GlyphButton(item.done ? "완료 취소" : "할 일 완료", item.done ? "checkmark.circle.fill" : "circle") {
                        Task {
                            await store.save {
                                let values: [String: Any] = ["done": !item.done, "expectedUpdatedAt": item.updatedAt]
                                _ = try await store.request("PATCH", "/todos/\(item.id)",
                                                             body: JSONSerialization.data(withJSONObject: values))
                            }
                        }
                    }.disabled(!editable || !store.writable)
                    Text(item.content).strikethrough(item.done).textSelection(.enabled)
                    Spacer()
                    if editable { actions(entry, delete: item.canDelete(store.userID, manager: store.canManage)) }
                }
                Caption([item.assigneeDisplayName ?? (item.assigneeId == nil ? "담당자 없음" : "이전 단원"),
                         item.dueDate].compactMap { $0 }.joined(separator: " · "), "person.circle")
                if let log = store.logs.first(where: { $0.id == item.practiceLogId }) {
                    Text("연결된 일지 · \(log.content)").font(.callout).lineLimit(2).foregroundStyle(.secondary)
                }
            }
        }
    }

    func actions(_ entry: Entry, delete: Bool) -> some View {
        Menu {
            Button("수정") { edit = entry }
            if delete { Button("삭제", role: .destructive) { removal = entry } }
        } label: { Image(systemName: "ellipsis.circle").font(.title2).frame(width: 48, height: 48) }
            .menuStyle(.borderlessButton).fixedSize().accessibilityLabel("기록 관리").disabled(!store.writable)
    }
}

private struct JournalEditor: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var store: SharedMaterialsStore
    let entry: MaterialJournal.Entry
    @State private var content: String
    @State private var measure = ""
    @State private var member: String
    @State private var log = ""
    @State private var members: [MaterialMember] = []
    @State private var problem: String?
    @State private var hasDate: Bool
    @State private var due: Date

    private var allowed: Bool {
        if let todo = entry.todo { return todo.canEdit(store.userID, manager: store.canManage) }
        if let log = entry.log { return log.authorId == store.userID || store.canManage }
        return true
    }

    // A server due date is a calendar day, never a UTC instant.
    private static var formatter: DateFormatter {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.calendar = Calendar(identifier: .gregorian)
        format.dateFormat = "yyyy-MM-dd"
        return format
    }

    init(store: SharedMaterialsStore, entry: MaterialJournal.Entry) {
        self.store = store
        self.entry = entry
        _content = State(initialValue: entry.content)
        _member = State(initialValue: entry.todo?.assigneeId ?? "")
        _hasDate = State(initialValue: entry.todo?.dueDate != nil)
        _due = State(initialValue: entry.todo?.dueDate.flatMap { Self.formatter.date(from: $0) } ?? Date())
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(entry.tasks ? "그룹 할 일" : "그룹 연습 일지").font(.headline)
                Text("이 곡의 모든 단원이 볼 수 있습니다.").foregroundStyle(.secondary)
                TextField(entry.tasks ? "무엇을 준비할까요?" : "오늘 연습한 내용", text: $content, axis: .vertical)
                    .lineLimit(3...8).inputStyle()
                if entry.tasks {
                    Picker("담당자", selection: $member) {
                        Text("미지정").tag("")
                        if !member.isEmpty && !members.contains(where: { $0.userId == member }) {
                            Text(entry.todo?.assigneeDisplayName ?? "기존 담당자").tag(member)
                        }
                        ForEach(members, id: \.userId) { Text($0.displayName).tag($0.userId) }
                    }.frame(minHeight: 48)
                    if entry.todo == nil {
                        Picker("연결할 일지", selection: $log) {
                            Text("없음").tag("")
                            ForEach(store.logs) { Text(String($0.content.prefix(32))).tag($0.id) }
                        }.frame(minHeight: 48)
                    }
                    Toggle("마감일", isOn: $hasDate).frame(minHeight: 48)
                    if hasDate { DatePicker("날짜", selection: $due, displayedComponents: .date) }
                } else if entry.log == nil {
                    TextField("연결할 마디 번호 (선택)", text: $measure).inputStyle()
                }
                if let error = store.message ?? store.loadError ?? problem { Text(error).foregroundStyle(.red) }
                HStack {
                    Button("취소") { dismiss() }.buttonStyle(ActionStyle())
                    Spacer()
                    if store.writing { ProgressView() }
                    Button("저장") { Task { if await store.save(save) { dismiss() } } }
                        .buttonStyle(ActionStyle(primary: true))
                        .disabled(!allowed || !store.writable || content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                  || (!measure.isEmpty && (Int(measure) ?? 0) < 1))
                }
            }.padding(20)
        }.frame(minWidth: 280, idealWidth: 430, idealHeight: 480)
        .disabled(store.writing).interactiveDismissDisabled(store.writing)
        .task {
            guard entry.tasks else { return }
            do { members = try await store.get("/groups/\(store.groupID)/members") }
            catch { if !Task.isCancelled { problem = "그룹 담당자 목록을 불러올 수 없습니다." } }
        }
    }

    func save() async throws {
        var values: [String: Any] = ["content": content]
        let updating = entry.todo != nil || entry.log != nil
        let path: String
        if entry.tasks {
            if let item = entry.todo {
                values["expectedUpdatedAt"] = item.updatedAt
                path = "/todos/\(item.id)"
            } else {
                if !log.isEmpty { values["practiceLogId"] = log }
                path = store.root + "/todos"
            }
            if member != (entry.todo?.assigneeId ?? "") {
                values["assigneeId"] = member.isEmpty ? NSNull() : member as Any
            }
            let date = hasDate ? Self.formatter.string(from: due) : nil
            if date != entry.todo?.dueDate { values["dueDate"] = date as Any? ?? NSNull() }
        } else if let item = entry.log {
            values["expectedUpdatedAt"] = item.updatedAt
            path = "/logs/\(item.id)"
        } else {
            if let number = Int(measure) { values["anchors"] = [["measureNumber": number]] }
            path = store.root + "/logs"
        }
        _ = try await store.request(updating ? "PATCH" : "POST", path,
                                    body: JSONSerialization.data(withJSONObject: values))
    }
}
