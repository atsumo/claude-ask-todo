package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/mattn/go-runewidth"
)

var (
	dim    = lipgloss.NewStyle().Faint(true)
	bold   = lipgloss.NewStyle().Bold(true)
	accent = lipgloss.NewStyle().Foreground(lipgloss.Color("208")).Bold(true)
	green  = lipgloss.NewStyle().Foreground(lipgloss.Color("42"))
	selBar = lipgloss.NewStyle().Foreground(lipgloss.Color("208"))
)

type mode int

const (
	modeList mode = iota
	modeTodo
	modeInput
)

type tickMsg time.Time
type statusMsg string

type model struct {
	dir      string
	layer    bool
	w, h     int
	now      time.Time
	sessions []Session
	sel      int
	todoSel  int
	mode     mode
	input    textinput.Model
	sent     map[string]string // "sid/itemId" -> value
	status   string
}

func newModel(dir string, layer bool) model {
	ti := textinput.New()
	ti.Prompt = "回答> "
	ti.CharLimit = 2000
	return model{dir: dir, layer: layer, w: 100, h: 30, input: ti, sent: map[string]string{}, now: time.Now()}
}

func (m model) Init() tea.Cmd { return tick() }

func tick() tea.Cmd {
	return tea.Tick(time.Second, func(t time.Time) tea.Msg { return tickMsg(t) })
}

func (m *model) reload() {
	m.now = time.Now()
	m.sessions = loadSessions(m.dir, m.now)
	open := map[string]bool{}
	for _, r := range openQuestions(m.sessions) {
		open[r.key()] = true
	}
	for _, r := range openTodos(m.sessions) {
		open[r.key()] = true
	}
	for k := range m.sent { // gone from the session file => result visible
		if !open[k] {
			delete(m.sent, k)
		}
	}
	if n := len(openQuestions(m.sessions)); m.sel >= n {
		m.sel = max(0, n-1)
	}
	if n := len(openTodos(m.sessions)); m.todoSel >= n {
		m.todoSel = max(0, n-1)
	}
}

func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.w, m.h = msg.Width, msg.Height
	case tickMsg:
		m.reload()
		return m, tick()
	case statusMsg:
		m.status = string(msg)
	case tea.KeyMsg:
		return m.key(msg)
	}
	return m, nil
}

func (m model) quit() (tea.Model, tea.Cmd) {
	if m.layer && os.Getenv("REX_SESSION") != "" && os.Getenv("REX_BLOCK") != "" {
		if detachSelf() == nil {
			return m, nil
		}
	}
	return m, tea.Quit
}

func (m model) key(k tea.KeyMsg) (tea.Model, tea.Cmd) {
	s := k.String()
	if s == "ctrl+c" {
		return m, tea.Quit
	}
	if m.mode == modeInput {
		switch s {
		case "esc":
			m.mode = modeList
			m.input.Blur()
		case "enter":
			v := strings.TrimSpace(m.input.Value())
			if v != "" {
				m.answer(v)
			}
			m.mode = modeList
			m.input.Blur()
			m.input.SetValue("")
		default:
			var c tea.Cmd
			m.input, c = m.input.Update(k)
			return m, c
		}
		return m, nil
	}
	qs := openQuestions(m.sessions)
	ts := openTodos(m.sessions)
	switch s {
	case "q", "esc":
		if m.mode == modeTodo {
			m.mode = modeList
			return m, nil
		}
		return m.quit()
	case "t":
		if m.mode == modeTodo {
			m.mode = modeList
		} else {
			m.mode = modeTodo
		}
	case "j", "down":
		if m.mode == modeTodo {
			m.todoSel = min(m.todoSel+1, max(0, len(ts)-1))
		} else {
			m.sel = min(m.sel+1, max(0, len(qs)-1))
		}
	case "k", "up":
		if m.mode == modeTodo {
			m.todoSel = max(0, m.todoSel-1)
		} else {
			m.sel = max(0, m.sel-1)
		}
	case "x", " ":
		if m.mode == modeTodo && m.todoSel < len(ts) {
			r := ts[m.todoSel]
			if _, sent := m.sent[r.key()]; !sent {
				if _, err := writeInbox(m.dir, r.S.SessionID, Request{Action: "done", ItemID: r.Item.ID}); err != nil {
					m.status = "書き込み失敗: " + err.Error()
				} else {
					m.sent[r.key()] = "完了"
				}
			}
		}
	case "1", "2", "3", "4":
		if m.mode == modeList && m.sel < len(qs) {
			i := int(s[0] - '1')
			if i < len(qs[m.sel].Item.Choices) {
				m.answer(qs[m.sel].Item.Choices[i])
			}
		}
	case "r":
		if m.mode == modeList && m.sel < len(qs) {
			if _, sent := m.sent[qs[m.sel].key()]; !sent {
				m.mode = modeInput
				m.input.Focus()
				return m, textinput.Blink
			}
		}
	case "enter":
		var r *Ref
		if m.mode == modeTodo && m.todoSel < len(ts) {
			r = &ts[m.todoSel]
		} else if m.mode == modeList && m.sel < len(qs) {
			r = &qs[m.sel]
		}
		if r != nil {
			if err := jump(r.S); err != nil {
				m.status = "移動できません: " + err.Error()
			} else if m.layer {
				return m.quit()
			}
		}
	}
	return m, nil
}

func (m *model) answer(v string) {
	qs := openQuestions(m.sessions)
	if m.sel >= len(qs) {
		return
	}
	r := qs[m.sel]
	if _, sent := m.sent[r.key()]; sent {
		return
	}
	if _, err := writeInbox(m.dir, r.S.SessionID, Request{Action: "answer", ItemID: r.Item.ID, Value: v}); err != nil {
		m.status = "書き込み失敗: " + err.Error()
		return
	}
	m.sent[r.key()] = v
	m.status = ""
}

// ---- rex ----

func rexOut(args ...string) ([]byte, error) { return exec.Command("rex", args...).Output() }

func detachSelf() error {
	args := fmt.Sprintf(`{"session_id":%q,"block_id":%q}`, os.Getenv("REX_SESSION"), os.Getenv("REX_BLOCK"))
	return exec.Command("rex", "api", "call", "session.detach_block", args).Run()
}

func jump(s Session) error {
	if s.RexBlockID == "" {
		return fmt.Errorf("Rex 外のセッション")
	}
	if s.RexSessionID != "" && s.RexSessionID != os.Getenv("REX_SESSION") {
		out, err := rexOut("client", "ls", "--json")
		if err != nil {
			return err
		}
		var res struct {
			Clients []struct {
				ID   string `json:"client_id"`
				Info struct {
					Kind string `json:"kind"`
				} `json:"info"`
			} `json:"clients"`
		}
		_ = json.Unmarshal(out, &res)
		for _, c := range res.Clients {
			if c.Info.Kind == "app" {
				if _, err := rexOut("-C", c.ID, "do", "session.select", "session_id="+s.RexSessionID); err != nil {
					return err
				}
				break
			}
		}
	}
	args := []string{"focus"}
	if s.RexSessionID != "" {
		args = append(args, "-s", s.RexSessionID)
	}
	_, err := rexOut(append(args, s.RexBlockID)...)
	return err
}

// ---- view ----

func fit(s string, w int) string {
	if w <= 0 {
		return ""
	}
	return runewidth.FillRight(runewidth.Truncate(s, w, "…"), w)
}

func wrap(s string, w int) []string {
	var out []string
	for _, para := range strings.Split(s, "\n") {
		cur, cw := "", 0
		for _, r := range para {
			rw := runewidth.RuneWidth(r)
			if cw+rw > w {
				out = append(out, cur)
				cur, cw = "", 0
			}
			cur += string(r)
			cw += rw
		}
		out = append(out, cur)
	}
	return out
}

func (m model) View() string {
	qs := openQuestions(m.sessions)
	ts := openTodos(m.sessions)
	w := m.w
	rule := dim.Render(strings.Repeat("─", w))

	head := accent.Render("◆ ask-todo") + "  " + bold.Render(fmt.Sprintf("確認 %d · TODO %d", len(qs), len(ts)))
	right := fmt.Sprintf("%d sessions", len(m.sessions))
	gap := w - lipgloss.Width(head) - runewidth.StringWidth(right)
	head += strings.Repeat(" ", max(1, gap)) + dim.Render(right)

	bodyH := max(3, m.h-4)
	lw := max(24, w*45/100)
	rw := max(10, w-lw-3)
	var left, rgt []string
	if m.mode == modeTodo {
		left, rgt = m.todoView(ts, lw, rw, bodyH)
	} else {
		left, rgt = m.listView(qs, ts, lw, rw, bodyH)
	}
	var b strings.Builder
	b.WriteString(head + "\n" + rule + "\n")
	for i := 0; i < bodyH; i++ {
		l, r := strings.Repeat(" ", lw), ""
		if i < len(left) {
			l = left[i]
			if pad := lw - lipgloss.Width(l); pad > 0 {
				l += strings.Repeat(" ", pad)
			}
		}
		if i < len(rgt) {
			r = rgt[i]
		}
		b.WriteString(l + dim.Render(" │ ") + r + "\n")
	}
	b.WriteString(rule + "\n")
	switch {
	case m.mode == modeInput:
		b.WriteString(" " + m.input.View() + dim.Render("  enter 送信 · esc 取消"))
	case m.status != "":
		b.WriteString(" " + m.status)
	case m.mode == modeTodo:
		b.WriteString(dim.Render(" j/k 移動 · x/space 完了 · enter ジャンプ · t 戻る · q 閉じる"))
	default:
		b.WriteString(dim.Render(" j/k 移動 · 1-4 回答 · r 自由記述 · t TODO · enter ジャンプ · q 閉じる"))
	}
	return b.String()
}

func (m model) listView(qs, ts []Ref, lw, rw, h int) ([]string, []string) {
	left := []string{bold.Render(fit(fmt.Sprintf(" 確認を待っている %d", len(qs)), lw))}
	if len(qs) == 0 {
		left = append(left, "", fit(" 待っている確認はありません。", lw))
	}
	// scroll: reserve ~5 lines for the TODO summary
	listH := max(2, h-6)
	off := 0
	if per := max(1, (listH-1)/2); m.sel >= per {
		off = m.sel - per + 1
	}
	for i := off; i < len(qs) && len(left)+2 <= listH+1; i++ {
		r := qs[i]
		_, sent := m.sent[r.key()]
		age := ageText(r.born(), m.now)
		nameW := lw - 4 - runewidth.StringWidth(age) - 1
		bar, dot := "  ", "●"
		if i == m.sel {
			bar = selBar.Render("▌")
		}
		l1 := fit(r.S.Label, nameW) + " " + age
		l2 := "   " + fit(oneLine(r.Item.Text), lw-3)
		if sent {
			left = append(left, dim.Render(bar+dot+" "+l1), dim.Render(fit(l2, lw)))
			continue
		}
		dotS := accent.Render(dot)
		if i == m.sel {
			left = append(left, bar+dotS+" "+bold.Render(l1), fit(l2, lw))
		} else {
			left = append(left, bar+dotS+" "+l1, dim.Render(fit(l2, lw)))
		}
	}
	for len(left) < h-3 {
		left = append(left, "")
	}
	left = append(left[:min(len(left), h-3)], bold.Render(fit(fmt.Sprintf(" TODO %d", len(ts)), lw-12))+dim.Render("▸ t で開く"))
	per := map[string]int{}
	var order []string
	for _, r := range ts {
		if per[r.S.Label] == 0 {
			order = append(order, r.S.Label)
		}
		per[r.S.Label]++
	}
	var parts []string
	for _, l := range order {
		parts = append(parts, fmt.Sprintf("%s %d", l, per[l]))
	}
	left = append(left, dim.Render(fit("   "+strings.Join(parts, " · "), lw)))

	var rgt []string
	if m.sel < len(qs) {
		r := qs[m.sel]
		it := r.Item
		rgt = append(rgt, bold.Render(fit(fmt.Sprintf("%s · %s · %s", r.S.Label, it.ID, ageText(r.born(), m.now)), rw)), "")
		for _, l := range wrap(it.Text, rw) {
			rgt = append(rgt, bold.Render(l))
		}
		if it.Context != "" {
			for _, l := range wrap(it.Context, rw) {
				rgt = append(rgt, dim.Render(l))
			}
		}
		rgt = append(rgt, "")
		for i, c := range it.Choices {
			if i >= 4 {
				break
			}
			for j, l := range wrap(c, rw-5) {
				if j == 0 {
					rgt = append(rgt, " "+accent.Render(fmt.Sprint(i+1))+"  "+l)
				} else {
					rgt = append(rgt, "    "+l)
				}
			}
		}
		if it.Recommended != "" {
			for j, l := range wrap(it.Recommended, rw-7) {
				if j == 0 {
					rgt = append(rgt, " "+green.Render("推奨")+"  "+l)
				} else {
					rgt = append(rgt, "       "+l)
				}
			}
		}
		rgt = append(rgt, "")
		if v, ok := m.sent[r.key()]; ok {
			rgt = append(rgt, dim.Render(" 送信済み: "+v))
		} else {
			rgt = append(rgt, " "+accent.Render("r")+"  自由に書く   "+accent.Render("enter")+"  セッションへ移動")
		}
	}
	return left, rgt
}

func (m model) todoView(ts []Ref, lw, rw, h int) ([]string, []string) {
	left := []string{bold.Render(fit(fmt.Sprintf(" TODO %d", len(ts)), lw))}
	if len(ts) == 0 {
		left = append(left, "", fit(" TODO はありません。", lw))
	}
	off := max(0, m.todoSel-(h-3))
	for i := off; i < len(ts) && len(left) < h; i++ {
		r := ts[i]
		bar := "  "
		if i == m.todoSel {
			bar = selBar.Render("▌")
		}
		_, sent := m.sent[r.key()]
		line := fit(r.S.Label+"  "+oneLine(r.Item.Text), lw-3)
		if sent {
			left = append(left, dim.Render(bar+"✓ "+line))
		} else {
			left = append(left, bar+"☐ "+line)
		}
	}
	var rgt []string
	if m.todoSel < len(ts) {
		r := ts[m.todoSel]
		rgt = append(rgt, bold.Render(fit(r.S.Label+" · "+r.Item.ID, rw)), "")
		for _, l := range wrap(r.Item.Text, rw) {
			rgt = append(rgt, l)
		}
		if r.Item.Context != "" {
			rgt = append(rgt, "")
			for _, l := range wrap(r.Item.Context, rw) {
				rgt = append(rgt, dim.Render(l))
			}
		}
		if v, ok := m.sent[r.key()]; ok {
			rgt = append(rgt, "", dim.Render(" 送信済み: "+v))
		}
	}
	return left, rgt
}

func main() {
	args := os.Args[1:]
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		if args[0] != "panel" {
			fmt.Fprintln(os.Stderr, "usage: ask-todo-hub [panel] [--layer]")
			os.Exit(2)
		}
		args = args[1:]
	}
	fs := flag.NewFlagSet("panel", flag.ExitOnError)
	layer := fs.Bool("layer", false, "q/esc hides the Rex panel instead of quitting")
	_ = fs.Parse(args)
	m := newModel(baseDir(), *layer)
	m.reload()
	if _, err := tea.NewProgram(m, tea.WithAltScreen()).Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
