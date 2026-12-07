import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSettings, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSelect, TextInput, copyText, useToast } from '@getpaseo/plugin/client/ui';
import { CONFIG_FILE, defaultServers } from '../shared/settings.ts';
import { configJson, fromDrafts, importDrafts, newKey, presetDraft, presets, toDrafts, type ServerDraft } from './settings-draft.ts';

type Colors = PluginSurfaceProps['theme']['colors'];
type Draft = { revision: string; servers: ServerDraft[]; dirty: boolean; generation: number };

const INTRO = `Default servers apply to every workspace on this host. A workspace's ${CONFIG_FILE} replaces a server of the same name, or turns it off with null. A workspace server for the same extensions at the same path wins over a default with another name, and a default whose path a workspace lacks does not apply there.`;
const IMPORT = `Paste servers in the format of ${CONFIG_FILE}. A server replaces the one of the same name, null removes it, and other names are added.`;

function styles(colors: Colors) {
  return {
    block: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
    label: { color: colors.foreground, fontSize: 14 },
    hint: { color: colors.foregroundMuted, fontSize: 12 },
    error: { color: colors.statusDanger, fontSize: 12 },
    input: { flex: 1, minWidth: 0, borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, color: colors.foreground, backgroundColor: colors.surface0, fontSize: 14 },
    code: { fontFamily: 'monospace', fontSize: 13, minHeight: 96, textAlignVertical: 'top' as const },
    line: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8 },
    button: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 6, alignSelf: 'flex-start' as const, paddingVertical: 4 },
    link: { color: colors.accent, fontSize: 14 },
  };
}
type Styles = ReturnType<typeof styles>;

// A full-width row for editors that do not fit beside a label.
function Block({ label, hint, error, children, s }: { label: string; hint?: string; error?: string; children: ReactNode; s: Styles }) {
  return <View style={s.block}>
    <Text style={s.label}>{label}</Text>
    {hint ? <Text style={s.hint}>{hint}</Text> : null}
    {children}
    {error ? <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text> : null}
  </View>;
}
function Remove({ label, onPress, colors }: { label: string; onPress(): void; colors: Colors }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8} style={{ padding: 4 }}>
    <Icon name="X" size={16} color={colors.foregroundMuted} />
  </Pressable>;
}
function Add({ label, onPress, s, colors }: { label: string; onPress(): void; s: Styles; colors: Colors }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={s.button}>
    <Icon name="Plus" size={16} color={colors.accent} /><Text style={s.link}>{label}</Text>
  </Pressable>;
}

function ServerCard({ server, generation, errors, change, remove, s, colors }: { server: ServerDraft; generation: number; errors: Record<string, string>; change(update: (server: ServerDraft) => ServerDraft): void; remove(): void; s: Styles; colors: Colors }) {
  const id = `${generation}-${server.key}`;
  const error = (field: string) => errors[`${server.key}.${field}`];
  return <SettingsSection title={server.name.trim() || 'Unnamed server'}>
    <SettingsCard>
      <SettingsInput key={`${id}-name`} label="Name" hint={`The key in ${CONFIG_FILE}; a workspace entry with this name replaces this server.`} initialValue={server.name} placeholder="python" error={error('name')} onChangeText={name => change(item => ({ ...item, name }))} />
      <SettingsInput key={`${id}-command`} label="Command" hint="An executable on the daemon host, on its PATH or as a path." initialValue={server.command} placeholder="basedpyright-langserver" error={error('command')} onChangeText={command => change(item => ({ ...item, command }))} />
      <SettingsInput key={`${id}-path`} label="Path" hint="The workspace directory the server covers, runs in and uses as its root. Empty is the workspace root." initialValue={server.path} placeholder="." error={error('path')} onChangeText={path => change(item => ({ ...item, path }))} />
      <Block label="Arguments" hint="One argument per field, passed as is." s={s}>
        {server.args.map((row, index) => <View key={row.key} style={s.line}>
          <TextInput accessibilityLabel={`Argument ${index + 1}`} style={s.input} value={row.value} autoCapitalize="none" autoCorrect={false}
            onChangeText={value => change(item => ({ ...item, args: item.args.map(arg => arg.key === row.key ? { ...arg, value } : arg) }))} />
          <Remove label={`Remove argument ${index + 1}`} colors={colors} onPress={() => change(item => ({ ...item, args: item.args.filter(arg => arg.key !== row.key) }))} />
        </View>)}
        <Add label="Add argument" s={s} colors={colors} onPress={() => change(item => ({ ...item, args: [...item.args, { key: newKey(), value: '' }] }))} />
      </Block>
      <Block label="File extensions" hint="Each extension and the LSP language ID the server receives for it." error={error('languages')} s={s}>
        {server.languages.map(row => <View key={row.key} style={s.line}>
          <TextInput accessibilityLabel="File extension" placeholder="py" style={s.input} value={row.extension} autoCapitalize="none" autoCorrect={false}
            onChangeText={extension => change(item => ({ ...item, languages: item.languages.map(entry => entry.key === row.key ? { ...entry, extension } : entry) }))} />
          <TextInput accessibilityLabel="Language ID" placeholder="python" style={s.input} value={row.language} autoCapitalize="none" autoCorrect={false}
            onChangeText={language => change(item => ({ ...item, languages: item.languages.map(entry => entry.key === row.key ? { ...entry, language } : entry) }))} />
          <Remove label={`Remove ${row.extension || 'extension'}`} colors={colors} onPress={() => change(item => ({ ...item, languages: item.languages.filter(entry => entry.key !== row.key) }))} />
        </View>)}
        <Add label="Add extension" s={s} colors={colors} onPress={() => change(item => ({ ...item, languages: [...item.languages, { key: newKey(), extension: '', language: '' }] }))} />
      </Block>
      <Block label="Initialization options" hint="A JSON object sent with the initialize request." error={error('initializationOptions')} s={s}>
        <TextInput accessibilityLabel="Initialization options" style={[s.input, s.code]} value={server.initializationOptions} multiline autoCapitalize="none" autoCorrect={false} placeholder="{}"
          onChangeText={initializationOptions => change(item => ({ ...item, initializationOptions }))} />
      </Block>
      <Block label="Server settings" hint="A JSON object the server reads through workspace/configuration. Its keys depend on the server, such as basedpyright.analysis.typeCheckingMode." error={error('settings')} s={s}>
        <TextInput accessibilityLabel="Server settings" style={[s.input, s.code]} value={server.settings} multiline autoCapitalize="none" autoCorrect={false} placeholder="{}"
          onChangeText={settings => change(item => ({ ...item, settings }))} />
      </Block>
      <SettingsAction label="Remove this server" actionLabel="Remove" onPress={remove} />
    </SettingsCard>
  </SettingsSection>;
}

export function LspSettings({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(defaultServers);
  const toast = useToast();
  const s = useMemo(() => styles(theme.colors), [theme]);
  const [draft, setDraft] = useState<Draft>();
  const [preset, setPreset] = useState(presets[0].id);
  const [attempted, setAttempted] = useState(false);
  const [pasted, setPasted] = useState('');
  const [importError, setImportError] = useState<string>();
  const revision = settings.status === 'ready' ? settings.revision : undefined;
  // Capture the saved servers when the screen opens; refresh them after a save, or a change elsewhere when nothing is edited.
  useEffect(() => {
    if (settings.status !== 'ready' || (draft && (draft.dirty || draft.revision === settings.revision))) return;
    setDraft({ revision: settings.revision, servers: toDrafts(settings.values), dirty: false, generation: (draft?.generation ?? 0) + 1 });
    setAttempted(false);
  }, [revision, draft?.dirty, draft?.revision]);
  const result = useMemo(() => draft && fromDrafts(draft.servers), [draft]);

  if (settings.status === 'loading' || (settings.status === 'ready' && !draft)) return <Text style={[s.hint, { padding: 16 }]}>Loading…</Text>;
  if (settings.status === 'error') return <SettingsSection title="Default servers"><SettingsCard>
    <SettingsAction label="The settings could not be read" hint={settings.error} actionLabel="Retry" onPress={() => void settings.reload()} />
  </SettingsCard></SettingsSection>;
  if (settings.status === 'invalid') return <SettingsSection title="Default servers"><SettingsCard>
    <SettingsAction label="The saved default servers are invalid" hint={`${settings.error} Resetting removes all default servers.`} actionLabel="Reset" onPress={() => void settings.reset()} />
  </SettingsCard></SettingsSection>;
  if (!draft || !result) return null;

  const errors = attempted ? result.errors : Object.fromEntries(Object.entries(result.errors).filter(([key]) => /\.(initializationOptions|settings)$/.test(key)));
  const edit = (update: (servers: ServerDraft[]) => ServerDraft[]) => setDraft(current => current && { ...current, dirty: true, servers: update(current.servers) });
  const save = async () => {
    setAttempted(true);
    if (!result.values) return;
    // A stale revision is rejected, which keeps this draft and shows the conflict.
    if (await settings.save(result.values, draft.revision)) { setDraft(current => current && { ...current, dirty: false, revision: '' }); toast.show('Default servers saved.', { variant: 'success' }); }
  };
  const copy = async () => {
    if (!result.values) { setAttempted(true); toast.error('Fix the marked fields before copying.'); return; }
    try { await copyText(configJson(result.values)); toast.show(`Copied in the format of ${CONFIG_FILE}.`, { variant: 'success' }); }
    catch (error) { toast.error(`Copying failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  const importJson = () => {
    const imported = importDrafts(pasted, draft.servers);
    if ('error' in imported) { setImportError(imported.error); return; }
    edit(() => imported.drafts);
    setPasted('');
    const counts = [[imported.added, 'added'], [imported.replaced, 'replaced'], [imported.removed, 'removed']].filter(([count]) => count).map(([count, what]) => `${count} ${what}`);
    toast.show(counts.length ? `Imported: ${counts.join(', ')}. Save to apply.` : 'Nothing changed: no server has a name set to null.', { variant: counts.length ? 'success' : 'default' });
  };
  const problems = attempted && Object.keys(result.errors).length;

  return <View style={{ gap: layout.compact ? 16 : 24 }}>
    <SettingsSection title="Default servers" info={INTRO}>
      <SettingsCard>
        <SettingsAction label={draft.dirty ? 'Unsaved changes' : 'All changes saved'}
          hint={problems ? `Fix the ${problems === 1 ? 'marked field' : `${problems} marked fields`} to save.` : draft.dirty ? undefined : `${draft.servers.length} default ${draft.servers.length === 1 ? 'server' : 'servers'}.`}
          error={result.errors.form ?? settings.saveError} actionLabel={settings.saving ? 'Saving…' : 'Save'} disabled={!draft.dirty || settings.saving} onPress={() => void save()} />
        {draft.dirty ? <SettingsAction label="Discard changes" hint="Go back to the saved servers." actionLabel="Discard" onPress={() => { setDraft(current => current && { ...current, dirty: false, revision: '' }); }} /> : null}
        <SettingsAction label="Copy as JSON" hint={`Copies these servers as a ${CONFIG_FILE} file, for a workspace that needs its own copy.`} actionLabel="Copy" onPress={() => void copy()} />
      </SettingsCard>
    </SettingsSection>
    {draft.servers.length ? null : <Text style={[s.hint, { paddingHorizontal: 4 }]}>{`No default servers yet. Each workspace needs its own ${CONFIG_FILE} until you add one below.`}</Text>}
    {draft.servers.map(server => <ServerCard key={server.key} server={server} generation={draft.generation} errors={errors} s={s} colors={theme.colors}
      change={update => edit(servers => servers.map(item => item.key === server.key ? update(item) : item))}
      remove={() => edit(servers => servers.filter(item => item.key !== server.key))} />)}
    <SettingsSection title="Add a server">
      <SettingsCard>
        <SettingsSelect label="Start from" value={preset} options={presets.map(item => ({ label: item.label, value: item.id }))} onValueChange={setPreset} />
        <SettingsAction label="Add the server" hint="Every field can be changed afterwards. Save to apply it." actionLabel="Add" onPress={() => edit(servers => [...servers, presetDraft(preset, servers)])} />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title="Import JSON">
      <SettingsCard>
        <Block label="Servers as JSON" hint={IMPORT} error={importError} s={s}>
          <TextInput accessibilityLabel="Servers as JSON" style={[s.input, s.code]} value={pasted} multiline autoCapitalize="none" autoCorrect={false} placeholder={'{ "servers": { … } }'}
            onChangeText={text => { setPasted(text); setImportError(undefined); }} />
        </Block>
        <SettingsAction label="Merge into the servers above" hint="Save afterwards to apply them." actionLabel="Import" disabled={!pasted.trim()} onPress={importJson} />
      </SettingsCard>
    </SettingsSection>
  </View>;
}
