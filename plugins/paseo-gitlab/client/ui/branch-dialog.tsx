import { useRpc } from "../account";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/react-native";
import { useQuery } from "@tanstack/react-query";
import React, { useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { branchesRpc, createBranchRpc } from "../../shared/contract";
import { Button, errorText } from "./common";
import type { Ui } from "./detail";
import { useDebounced } from "./picker";
import { branchesKey } from "./queries";

const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, monospace", default: "Menlo" });
const LIST_HEIGHT = 240;

type Shortcut = { label: string; name: string };

function shortcutsFor(current: string | null, fallback: string | null): Shortcut[] {
  if (current && current === fallback) {
    return [{ label: "Current and default", name: current }];
  }
  return [
    ...(current ? [{ label: "Current", name: current }] : []),
    ...(fallback ? [{ label: "Default", name: fallback }] : []),
  ];
}

export function CreateBranchDialog({
  open,
  onClose,
  projectPath,
  currentBranch,
  initialName,
  onCreated,
  ui,
}: {
  open: boolean;
  onClose: () => void;
  projectPath: string;
  currentBranch: string | null;
  initialName: string;
  onCreated: (name: string) => void;
  ui: Ui;
}) {
  const { styles, theme } = ui;
  const readBranches = useRpc(branchesRpc);
  const createBranch = useRpc(createBranchRpc);
  const [name, setName] = useState(initialName);
  const [parent, setParent] = useState(currentBranch ?? "");
  const [term, setTerm] = useState("");
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const search = useDebounced(term.trim(), 200);

  useEffect(() => {
    if (open) {
      setName(initialName);
      setParent(currentBranch ?? "");
      setTerm("");
      setActive(0);
      setError(null);
    }
  }, [open]);

  const branches = useQuery({
    queryKey: branchesKey(projectPath, search),
    queryFn: () => readBranches({ projectPath, search }),
    enabled: open,
    placeholderData: (previous) => previous,
  });
  const defaultBranch = branches.data?.defaultBranch ?? null;
  const names = branches.data?.branches.map((branch) => branch.name) ?? [];
  const shortcuts = shortcutsFor(currentBranch, defaultBranch);

  useEffect(() => {
    if (open && !parent && defaultBranch) {
      setParent(defaultBranch);
    }
  }, [open, parent, defaultBranch]);
  useEffect(() => setActive(0), [search]);

  const submit = async () => {
    if (!name.trim() || !parent || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createBranch({ projectPath, name: name.trim(), ref: parent });
      onCreated(created.name);
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const choose = (branch: string) => {
    setParent(branch);
    setError(null);
  };

  return (
    <Modal
      title="Create branch"
      icon={<Icon name="GitBranch" size={16} color={theme.colors.foreground} />}
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
    >
      <Modal.Content>
        <View style={{ gap: 6 }}>
          <Text style={styles.sectionTitle}>Name</Text>
          <TextInput
            value={name}
            onChangeText={(next) => {
              setName(next);
              setError(null);
            }}
            onSubmitEditing={() => void submit()}
            placeholder="Branch name"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Branch name"
            style={[styles.input, { minHeight: 0, fontFamily: MONO }]}
          />
        </View>
        <View style={{ gap: 6 }}>
          <View style={styles.row}>
            <Text style={styles.sectionTitle}>From</Text>
            <Text style={[styles.text, { flex: 1, fontFamily: MONO }]} numberOfLines={1}>
              {parent || "…"}
            </Text>
          </View>
          {shortcuts.length > 0 ? (
            <View style={[styles.row, { flexWrap: "wrap" }]}>
              {shortcuts.map((shortcut) => {
                const selected = shortcut.name === parent;
                return (
                  <Pressable
                    key={shortcut.label}
                    accessibilityRole="button"
                    aria-pressed={selected}
                    accessibilityLabel={`${shortcut.label} branch, ${shortcut.name}`}
                    onPress={() => choose(shortcut.name)}
                    style={({ pressed }) => [
                      styles.button,
                      { flexDirection: "row", gap: 6, maxWidth: "100%" },
                      selected ? { borderColor: theme.colors.accent } : null,
                      pressed ? { opacity: 0.8 } : null,
                    ]}
                  >
                    <Text style={styles.small}>{shortcut.label}</Text>
                    <Text style={[styles.buttonLabel, { fontFamily: MONO, flexShrink: 1 }]} numberOfLines={1}>
                      {shortcut.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <TextInput
            value={term}
            onChangeText={setTerm}
            onKeyPress={(event) => {
              const key = event.nativeEvent.key;
              if (key === "ArrowDown" || key === "ArrowUp") {
                event.preventDefault();
                setActive((index) =>
                  Math.max(0, Math.min(names.length - 1, index + (key === "ArrowDown" ? 1 : -1))),
                );
              }
            }}
            onSubmitEditing={() => {
              const branch = names[active];
              if (branch) {
                choose(branch);
              }
            }}
            placeholder="Search branches"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Search branches"
            style={[styles.input, { minHeight: 0 }]}
          />
          <View style={[styles.card, { maxHeight: LIST_HEIGHT }]}>
            {branches.isError ? (
              <Text style={[styles.error, { padding: 8 }]}>{errorText(branches.error)}</Text>
            ) : !branches.data ? (
              <Text style={[styles.muted, { padding: 8 }]}>Loading branches…</Text>
            ) : names.length === 0 ? (
              <Text style={[styles.muted, { padding: 8 }]}>No branch matches.</Text>
            ) : (
              <ScrollView keyboardShouldPersistTaps="handled">
                {names.map((branch, index) => {
                  const selected = branch === parent;
                  return (
                    <Pressable
                      key={branch}
                      accessibilityRole="button"
                      aria-pressed={selected}
                      accessibilityLabel={branch}
                      onPress={() => choose(branch)}
                      onHoverIn={() => setActive(index)}
                      style={({ pressed }) => [
                        styles.row,
                        { paddingHorizontal: 10, paddingVertical: 6 },
                        index === active || pressed ? { backgroundColor: theme.colors.surface2 } : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.text,
                          { flex: 1, fontFamily: MONO },
                          selected ? { color: theme.colors.accent, fontWeight: "600" } : null,
                        ]}
                        numberOfLines={1}
                      >
                        {branch}
                      </Text>
                      {branch === currentBranch ? <Text style={styles.small}>current</Text> : null}
                      {branch === defaultBranch ? <Text style={styles.small}>default</Text> : null}
                      {selected ? <Icon name="Check" size={14} color={theme.colors.accent} /> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.row}>
          <View style={styles.spacer} />
          <Button label="Cancel" onPress={onClose} styles={styles} theme={theme} />
          <Button
            label="Create branch"
            primary
            busy={busy}
            disabled={!name.trim() || !parent}
            onPress={() => void submit()}
            styles={styles}
            theme={theme}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
