package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	protoVersion = 1
	staleAfter   = 120 * time.Second
)

type Item struct {
	ID          string   `json:"id"`
	Kind        string   `json:"kind"`
	Text        string   `json:"text"`
	Context     string   `json:"context,omitempty"`
	Recommended string   `json:"recommended,omitempty"`
	Choices     []string `json:"choices,omitempty"`
	Answer      string   `json:"answer,omitempty"`
	IsDone      bool     `json:"isDone"`
	CreatedAt   int64    `json:"createdAt,omitempty"`
}

type Session struct {
	Version      int    `json:"version"`
	SessionID    string `json:"sessionId"`
	RexSessionID string `json:"rexSessionId,omitempty"`
	RexBlockID   string `json:"rexBlockId,omitempty"`
	Label        string `json:"label"`
	Cwd          string `json:"cwd"`
	UpdatedAt    int64  `json:"updatedAt"`
	Items        []Item `json:"items"`
}

func baseDir() string {
	if d := os.Getenv("ASK_TODO_DIR"); d != "" {
		return d
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".cache", "ask-todo")
}

// parseSession decodes one session file. ok=false for unknown version or stale.
func parseSession(b []byte, now time.Time) (Session, bool) {
	var s Session
	if err := json.Unmarshal(b, &s); err != nil {
		return s, false
	}
	if s.Version != protoVersion || s.SessionID == "" {
		return s, false
	}
	if now.Sub(time.UnixMilli(s.UpdatedAt)) > staleAfter {
		return s, false
	}
	if s.Label == "" {
		s.Label = filepath.Base(s.Cwd)
	}
	return s, true
}

// loadSessions reads dir/sessions/*.json in filename order.
func loadSessions(dir string, now time.Time) []Session {
	files, _ := filepath.Glob(filepath.Join(dir, "sessions", "*.json"))
	sort.Strings(files)
	var out []Session
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		if s, ok := parseSession(b, now); ok {
			out = append(out, s)
		}
	}
	return out
}

type Request struct {
	Version int    `json:"version"`
	Action  string `json:"action"`
	ItemID  string `json:"itemId"`
	Value   string `json:"value,omitempty"`
	From    string `json:"from"`
	At      int64  `json:"at"`
}

// writeInbox writes inbox/<sessionId>/<ms>-<rand>.json via tmp + rename.
func writeInbox(dir, sessionID string, r Request) (string, error) {
	r.Version = protoVersion
	r.From = "hub"
	if r.At == 0 {
		r.At = time.Now().UnixMilli()
	}
	d := filepath.Join(dir, "inbox", sessionID)
	if err := os.MkdirAll(d, 0o755); err != nil {
		return "", err
	}
	rb := make([]byte, 3)
	_, _ = rand.Read(rb)
	name := fmt.Sprintf("%d-%s", r.At, hex.EncodeToString(rb))
	b, err := json.Marshal(r)
	if err != nil {
		return "", err
	}
	tmp := filepath.Join(d, name+".tmp")
	final := filepath.Join(d, name+".json")
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return "", err
	}
	return final, os.Rename(tmp, final)
}

type Ref struct {
	S    Session
	Item Item
	Ord  int
}

func (r Ref) key() string { return r.S.SessionID + "/" + r.Item.ID }

func (r Ref) born() int64 {
	if r.Item.CreatedAt > 0 {
		return r.Item.CreatedAt
	}
	return r.S.UpdatedAt
}

// openQuestions: kind question && !isDone, oldest first (createdAt, else file order).
func openQuestions(ss []Session) []Ref {
	var out []Ref
	n := 0
	for _, s := range ss {
		for _, it := range s.Items {
			if it.Kind == "question" && !it.IsDone {
				out = append(out, Ref{s, it, n})
				n++
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if (a.Item.CreatedAt > 0) != (b.Item.CreatedAt > 0) {
			return a.Item.CreatedAt > 0
		}
		if a.Item.CreatedAt > 0 {
			return a.Item.CreatedAt < b.Item.CreatedAt
		}
		return a.Ord < b.Ord
	})
	return out
}

func openTodos(ss []Session) []Ref {
	var out []Ref
	n := 0
	for _, s := range ss {
		for _, it := range s.Items {
			if it.Kind == "todo" && !it.IsDone {
				out = append(out, Ref{s, it, n})
				n++
			}
		}
	}
	return out
}

func ageText(ms int64, now time.Time) string {
	d := now.Sub(time.UnixMilli(ms))
	switch {
	case d < time.Minute:
		return "今"
	case d < time.Hour:
		return fmt.Sprintf("%d分前", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d時間前", int(d.Hours()))
	}
	return fmt.Sprintf("%d日前", int(d.Hours()/24))
}

func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }
