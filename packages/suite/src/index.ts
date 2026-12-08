// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { MessageDefinition } from "@lichtblick/message-definition";

import type { RegisterCameraModelArgs } from "./cameraModels";
import type { Immutable } from "./immutable";

export type { Immutable } from "./immutable";
// Expose all interfaces from about camera models
export type {
  FloatArray,
  DistortionModel,
  CameraInfo,
  Vector2,
  Vector3,
  ICameraModel,
  CameraModelBuilder,
  RegisterCameraModelArgs,
} from "./cameraModels";

// Valid types for parameter data (such as rosparams)
export type ParameterValue =
  | undefined
  | boolean
  | number
  | string
  | Date
  | Uint8Array
  | ParameterValue[]
  | { [key: string]: ParameterValue };

// Valid types for global variables
export type VariableValue =
  | undefined
  | boolean
  | number
  | string
  | VariableValue[]
  | { [key: string]: VariableValue };

export type VariableStruct = { [key: string]: VariableValue };

// Valid types for application settings
export type AppSettingValue = string | number | boolean | undefined;

export interface Time {
  sec: number;
  nsec: number;
}

/**
 * A topic is a namespace for specific types of messages
 */
export type Channel = {
  /** Opaque identity within the current data source. Do not derive it from a display label. */
  id: string;
  topic: string;
  schemaName: string;
  source: { kind: "native" } | { kind: "converted"; inputChannelId: string; converterId: string };
};

export type Topic = {
  /** Native channel identity, when the data source exposes individual channels. */
  channelId?: string;
  /**
   * topic name i.e. "/some/topic"
   */
  name: string;
  /**
   * The schema name is an identifier for the types of messages on this topic. Typically this is the
   * fully-qualified name of the message schema. The fully-qualified name depends on the data source
   * and data loaded by the data source.
   *
   * i.e. `package.Message` in protobuf-like serialization or `pkg/Msg` in ROS systems.
   */
  schemaName: string;

  /**
   * Lists any additional schema names available for subscribers on the topic. When subscribing to
   * a topic, the panel can request messages be automatically converted from schemaName into one
   * of the convertibleTo schemas using the convertTo option.
   */
  convertibleTo?: readonly string[];
  /** Registered conversion outputs, including converters with identical schema pairs. */
  conversionOutputs?: readonly {
    converterId: string;
    schemaName: string;
    displayName?: string;
    defaultConfig?: unknown;
  }[];
};

export type Subscription = {
  topic: string;
  /** Select one advertised channel, including virtual converter outputs. Unknown IDs deliver nothing. */
  channelId?: string;

  /**
   * If a topic has additional schema names, specifying a schema name will convert messages on that
   * topic to the convertTo schema using a registered message converter. MessageEvents for the
   * subscription will contain the converted message and an originalMessageEvent field with the
   * original message event.
   */
  convertTo?: string;
  /** Select an exact converter registration. An unavailable ID never falls back. */
  converterId?: string;

  /**
   * Setting preload to _true_ hints to the data source that it should attempt to load all available
   * messages for the topic. The default behavior is to only load messages for the current frame.
   *
   * **Only** topics with `preload: true` are available in the `allFrames` render state.
   */
  preload?: boolean;

  /**
   * Optional sampling policy for message delivery.
   * If not specified, all messages are delivered.
   *
   * `latest-per-render-tick` delivers at most the latest message per topic per render tick.
   * This can reduce decoding work for high-rate topics when only the latest value is needed.
   */
  sampling?: {
    mode: "latest-per-render-tick";
  };
};

/**
 * An array of metadata entries. Each entry includes a name and a map of key-value pairs
 * representing the metadata associated with that name.
 */

/**
 * A metadata object containing a name and a map of key-value pairs representing the metadata.
 */
export type Metadata = {
  /**
   * The name of the metadata entry.
   */
  readonly name: string;

  /**
   * A key-value object associated with the metadata entry.
   */
  readonly metadata: Record<string, string>;
};

/** Describes the source of a message and the converter used to produce it, if any. */
export type MessageOrigin =
  | { kind: "original"; sourceSchemaName: string; sourceChannelId?: string }
  | { kind: "converted"; sourceSchemaName: string; converterId: string; sourceChannelId?: string };

export type MessageStreamDescriptor = {
  /** Advertised channel identity, when settings address outputs directly. */
  channelId?: string;
  topic: string;
  schemaName: string;
  origin: MessageOrigin;
};

/** A message event frames message data with the topic and receive time. */
export type MessageEvent<T = unknown> = {
  /** Identity of the native or virtual channel carrying this message. */
  channelId?: string;
  /** The topic name this message was received on, i.e. "/some/topic" */
  topic: string;
  /**
   * The schema name is an identifier for the schema of the message within the message event.
   */
  schemaName: string;
  /**
   * The time in nanoseconds this message was received. This may be set by the
   * local system clock or the data source, depending on the data source used
   * and whether time is simulated via a /clock topic or similar mechanism.
   * The timestamp is often nanoseconds since the UNIX epoch, but may be
   * relative to another event such as system boot time or simulation start
   * time depending on the context.
   */
  receiveTime: Time;
  /**
   * The time in nanoseconds this message was originally published. This is
   * only available for some data sources. The timestamp is often nanoseconds
   * since the UNIX epoch, but may be relative to another event such as system
   * boot time or simulation start time depending on the context.
   */
  publishTime?: Time;
  /** The deserialized message as a JavaScript object. */
  message: T;
  /**
   * The approximate size of this message in its serialized form. This can be
   * useful for statistics tracking and cache eviction.
   */
  sizeInBytes: number;

  /**
   * When subscribing to a topic using the `convertTo` option, the message event `message`
   * contains the converted message and the originalMessageEvent field contains the original
   * un-converted message event.
   */
  originalMessageEvent?: MessageEvent;

  topicConfig?: unknown;
  /** Message origin. Omitted metadata denotes original data. Topic remains the source topic. */
  origin?: MessageOrigin;
};

export interface LayoutActions {
  /** Open a new panel or update an existing panel in the layout.  */
  addPanel(params: {
    /**
     * Where to position the panel. Currently, only "sibling" is supported which indicates the
     * new panel will be adjacent to the calling panel.
     */
    position: "sibling";

    /**
     * The type of panel to open. For internal panels, this corresponds to the `static panelType`.
     * For extension panels, this `"extensionName.panelName"` where extensionName is the `name`
     * field from the extension's package.json, and panelName is the name provided to
     * `registerPanel()`.
     */
    type: string;

    /**
     * Whether to update an existing sibling panel of the same type, if it already exists. If
     * false, a new panel will always be added.
     */
    updateIfExists: boolean;

    /**
     * A function that returns the state for the new panel. If updating an existing panel, the
     * existing state will be passed in.
     * @see `updateIfExists`
     */
    getState: (existingState?: unknown) => unknown;
  }): void;
}

export type RenderState = {
  /**
   * The latest messages for the current render frame. These are new messages since the last render frame.
   */
  currentFrame?: MessageEvent[];

  /**
   * True if the data source performed a seek. This indicates that some data may have been skipped
   * (never appeared in the `currentFrame`), so panels should clear out any stale state to avoid
   * displaying incorrect data.
   */
  didSeek?: boolean;

  /**
   * All available messages. Best-effort list of all available messages.
   */
  allFrames?: MessageEvent[];

  /**
   * Map of current parameter values. Parameters are key/value pairs associated with the data
   * source, and may not be available for all data sources. For example, ROS 1 live connections
   * support parameters through the Parameter Server <http://wiki.ros.org/Parameter%20Server>.
   */
  parameters?: Map<string, ParameterValue>;

  /**
   * Transient panel state shared between panels of the same type. This can be any data a
   * panel author wishes to share between panels.
   */
  sharedPanelState?: Record<string, unknown>;

  /**
   * Map of current Studio variables. Variables are key/value pairs that are globally accessible
   * to panels and scripts in the current layout. See
   * <https://docs.foxglove.dev/docs/visualization/variables> for more information.
   */
  variables?: Map<string, VariableValue>;

  /**
   * List of available topics. This list includes subscribed and unsubscribed topics.
   */
  topics?: Topic[];
  /** Native and virtual channels available for exact stream selection. */
  channels?: Channel[];

  /**
   * List of available services. This list includes all services provided by the data source.
   */
  services?: string[];

  /**
   * A timestamp value indicating the current playback time.
   */
  currentTime?: Time;

  /**
   * The start timestamp of the playback range for the current data source. For offline files it
   * is expected to be present. For live connections, the start time may or may not be present
   * depending on the data source.
   */
  startTime?: Time;

  /**
   * The end timestamp of the playback range for the current data source. For offline files it
   * is expected to be present. For live connections, the end time may or may not be present
   * depending on the data source.
   */
  endTime?: Time;

  /**
   * A seconds value indicating a preview time. The preview time is set when a user hovers
   * over the seek bar or when a panel sets the preview time explicitly. The preview time
   * is a seconds value within the playback range.
   *
   * i.e. A plot panel may set the preview time when a user is hovering over the plot to signal
   * to other panels where the user is currently hovering and allow them to render accordingly.
   */
  previewTime?: number | undefined;

  /** The color scheme currently in use throughout the app. */
  colorScheme?: "dark" | "light";

  /** Application settings. This will only contain subscribed application setting key/values */
  appSettings?: Map<string, AppSettingValue>;
};

export type SubscribeMessageRangeArgs = {
  /** Select one advertised native or virtual channel. */
  channelId?: string;
  /** Select an exact registered converter for the requested output schema. */
  converterId?: string;
  /**
   * Topic to be subscribed to.
   */
  topic: string;

  /**
   * Inclusive start of the range, in log time. When omitted, reading starts at the beginning of
   * the data source.
   */
  start?: Time;

  /**
   * Inclusive end of the range, in log time. When omitted, reading continues to the end of the
   * data source. If `end` is before `start`, the range is empty and no messages are delivered.
   */
  end?: Time;

  /**
   * Convert messages to this schema before delivering to the subscriber.
   *
   * MessageEvents for the subscription will contain the converted message and an
   * `originalMessageEvent` field with the original message event. If no `convertTo` schema is
   * specified, then no message converters will be used. If no message converter exists for
   * converting the original schema to the `convertTo` schema, then no messages are delivered for
   * this subscription.
   */
  convertTo?: string;

  /**
   * The `onNewRangeIterator` callback function is invoked whenever message data becomes available for
   * the subscribed topic.
   *
   * Your function should process messages by iterating through the supplied async iterable. Each element
   * in the iterable represents a batch containing message events for the subscription's topic. Both the batches and
   * individual messages are ordered by _log time_. The iterator completes when no additional messages remain
   * to be read.
   *
   * ```typescript
   * async function onNewRangeIterator(batchIterator) {
   *   for await (const batch of batchIterator) {
   *     //...
   *   }
   * }
   * ```
   *
   * The `onNewRangeIterator` callback is triggered again whenever upstream topic data undergoes changes. For instance, this occurs when
   * subscribing to a user-script output topic and the script is modified, or when subscribing to an aliased topic where
   * the alias configuration changes. Following topic data changes, the existing iterator terminates, rendering its data
   * obsolete. Upon receiving a new `onNewRangeIterator` call, you should discard any previously received data.
   *
   * Should your `onNewRangeIterator` function encounter an error, the iterator will terminate and no additional
   * messages will be delivered until `onNewRangeIterator` is invoked again. Any errors will be displayed in the problems sidebar
   * to ensure user visibility.
   */
  onNewRangeIterator: (batchIterator: AsyncIterable<Immutable<MessageEvent[]>>) => Promise<void>;
};

export type PanelExtensionContext = {
  /**
   * The root element for the panel. Add your panel elements as children under this element.
   */
  readonly panelElement: HTMLDivElement;

  /**
   * Initial panel state
   */
  readonly initialState: unknown;

  /** Actions the panel may perform related to the user's current layout. */
  readonly layout: LayoutActions;

  /**
   * Identifies the semantics of the data being played back, such as which topics or parameters
   * are semantically meaningful or normalization conventions to use. This typically maps to a
   * shorthand identifier for a robotics framework such as "ros1", "ros2", or "ulog". See the MCAP
   * profiles concept at <https://github.com/foxglove/mcap/blob/main/docs/specification/appendix.md#well-known-profiles>.
   */
  readonly dataSourceProfile?: string;

  /**
   * An array of metadata entries. Each entry includes a name and a map of key-value pairs
   * representing the metadata associated with that name (only avaiable in MCAP files).
   */
  readonly metadata?: ReadonlyArray<Readonly<Metadata>>;

  /**
   * Subscribe to updates on this field within the render state. Render will only be invoked when
   * this field changes.
   */
  watch: (field: keyof RenderState) => void;

  /**
   * Save arbitrary object as persisted panel state. This state is persisted for the panel
   * within a layout.
   *
   * The state value should be JSON serializable.
   */
  saveState: (state: Partial<unknown>) => void;

  /**
   * Set the value of parameter name to value.
   *
   * @param name The name of the parameter to set.
   * @param value The new value of the parameter.
   */
  setParameter: (name: string, value: ParameterValue) => void;

  /**
   * Set the transient state shared by panels of the same type as the caller of this function.
   * This will not be persisted in the layout.
   */
  setSharedPanelState: (state: undefined | Record<string, unknown>) => void;

  /**
   * Set the value of variable name to value.
   *
   * @param name The name of the variable to set.
   * @param value The new value of the variable.
   */
  setVariable: (name: string, value: VariableValue) => void;

  /**
   * Set the active preview time. Setting the preview time to undefined clears the preview time.
   */
  setPreviewTime: (time: number | undefined) => void;

  /**
   * Seek playback to the given time. Behaves as if the user had clicked the playback bar
   * to seek.
   *
   * Clients can pass a number or alternatively a Time object for greater precision.
   */
  seekPlayback?: (time: number | Time) => void;

  /**
   * Subscribe to an array of topic names.
   *
   * Subscribe will update the current subscriptions to the list of topic names. Passing an empty
   * array will unsubscribe from all topics.
   *
   * Calling subscribe with an empty array of topics is analagous to unsubscribeAll.
   *
   * @deprecated Use `subscribe` with an array of Subscription objects instead.
   */
  subscribe(topics: string[]): void;

  /**
   * Subscribe to an array of topics with additional options for each subscription.
   *
   * Subscribe will update the current subscriptions to the new list of Subscriptions and
   * unsubscribe from any previously subscribed topics no longer in the Subscription list. Passing
   * an empty array will unsubscribe from all topics.
   *
   * Calling subscribe with an empty array is analagous to unsubscribeAll.
   *
   * Note: sampling requests are treated as a best-effort hint. Sampling is only enabled when all
   * consumers for a topic allow it (including any message converters), and is disabled when
   * `preload: true` or when converters do not explicitly support latest-per-render-tick sampling.
   */
  subscribe(subscriptions: Subscription[]): void;

  /**
   * Unsubscribe from all topics.
   *
   * Note: This is analagous to calling subscribe([]) with an empty array of topics.
   */
  unsubscribeAll(): void;

  /**
   * Subscribe to any changes in application settings for an array of setting names.
   */
  subscribeAppSettings(settings: string[]): void;

  /**
   * Indicate intent to publish messages on a specific topic.
   *
   * @param topic The topic on which the extension will publish messages.
   * @param schemaName The name of the schema that the published messages will conform to.
   * @param options Options passed to the current data source for additional configuration.
   */
  advertise?(topic: string, schemaName: string, options?: Record<string, unknown>): void;

  /**
   * Indicate that you no longer want to advertise on this topic.
   */
  unadvertise?(topic: string): void;

  /**
   * Publish a message on a given topic. You must first advertise on the topic before publishing.
   *
   * @param topic The name of the topic to publish the message on
   * @param message The message to publish
   */
  publish?(topic: string, message: unknown): void;

  /**
   * Call a service.
   *
   * @param service The name of the service to call
   * @param request The request payload for the service call
   * @returns A promise that resolves when the result is available or rejected with an error
   */
  callService?(service: string, request: unknown): Promise<unknown>;

  /**
   * Process render events for the panel. Each render event receives a render state and a done callback.
   * Render events occur frequently (60hz, 30hz, etc).
   *
   * The done callback should be called once the panel has rendered the render state.
   */
  onRender?: (renderState: Immutable<RenderState>, done: () => void) => void;

  /**
   * Updates the panel's settings editor. Call this every time you want to update
   * the representation of the panel settings in the editor.
   */
  updatePanelSettingsEditor(settings: Immutable<SettingsTree>): void;

  /**
   * Updates the panel's default title. Users can always override the default title by editing it
   * manually. A value of `undefined` will display the panel's name in the title bar.
   */
  setDefaultPanelTitle(defaultTitle: string | undefined): void;

  /**
   * Enables subscription to retrieve message history for a specified topic from the active data source.
   * By default the complete history is read; set {@link SubscribeMessageRangeArgs.start | start} and/or
   * {@link SubscribeMessageRangeArgs.end | end} to read only that window.
   *
   * See {@link SubscribeMessageRangeArgs} for more information on behavior.
   *
   * Note: This functionality is unavailable for real-time data sources, including foxglove_bridge, rosbridge, or ROS 1
   * native connections. For such sources, you must utilize `context.subscribe()` and
   * `watch("currentFrame")`.
   *
   * @returns A cleanup function that terminates the topic subscription, cancels the running async iterator,
   * and blocks future invocations of {@link SubscribeMessageRangeArgs.onNewRangeIterator | onNewRangeIterator}.
   */
  unstable_subscribeMessageRange: (args: SubscribeMessageRangeArgs) => () => void;

  /**
   * Reads the most recent message on `topic` at or before `time`, without moving the playback
   * cursor and without affecting `currentFrame`, `didSeek`, or any other panel's subscriptions.
   *
   * Unlike `subscribe()` + `watch("currentFrame")` or `seekPlayback()`, this does not depend on
   * shared playback state, so multiple calls — including concurrent calls issued via
   * `Promise.all()` for different topics or timestamps — are fully independent of each other and
   * of the current playback position.
   *
   * Note: This functionality is unavailable for real-time data sources, including foxglove_bridge,
   * rosbridge, or ROS 1 native connections. For such sources this resolves to `undefined`.
   *
   * @returns The message at or before `time`, or `undefined` if none exists or the active data
   * source does not support point-in-time queries.
   */
  getMessageAtTime?: (topic: string, time: Time) => Promise<MessageEvent | undefined>;

  /**
   * Returns the schema definition for a given topic, without requiring a subscription or reading
   * any message data. Useful for inspecting message field structure (e.g. building field path
   * selectors) at panel initialization time.
   *
   * @param topic The name of the topic whose schema should be returned.
   * @returns The `MessageDefinition` for the topic's schema, or `undefined` if the topic is
   *   unknown or no active data source is available.
   */
  getTopicSchema: (topic: string) => Immutable<MessageDefinition> | undefined;

  /**
   * Returns the schema definition for a given schemaName, without requiring a subscription or reading
   * any message data.
   *
   * @param schemaName The name of the schema whose definition should be returned.
   * @returns The `MessageDefinition` for the schema, or `undefined`
   *   if the schema is unknown or no active data source is available.
   */
  getSchema: (schemaName: string) => Immutable<MessageDefinition> | undefined;
};

export type ExtensionPanelRegistration = {
  // Unique name of the panel within your extension
  //
  // NOTE: Panel names within your extension must be unique. The panel name identifies this panel
  // within a layout. Changing the panel name will cause layouts using the old name unable to load
  // your panel.
  name: string;

  /**
   * This function is invoked when your panel is initialized
   * @return: (optional) A function which is called when the panel is removed or replaced. Typically intended for cleanup logic to gracefully teardown your panel.
   */
  initPanel: (context: PanelExtensionContext) => void | (() => void);
};

export interface PanelSettings<ExtensionSettings> {
  /**
   * @param config value of the custom settings. It's type is the type of the object defined in the *defaultConfig* property
   * @returns
   * a settings tree node defined as it would be defined in an extension.
   * Output-aware panels merge this into the corresponding converter output node.
   * Legacy panels use the topic node at ["topics", "__topic_name__"].
   */
  settings: (config?: ExtensionSettings) => SettingsTreeNode;
  /**
   * Simple settings handler run right after the default handler for settings.
   * @param config is mutated, modifying it allows the state value to be modified and then sent to the converter.
   * Output-aware panels supply isolated output config and translate action paths to the legacy topic path.
   */
  handler: (action: SettingsTreeAction, config?: ExtensionSettings) => void;
  defaultConfig?: ExtensionSettings;
}

export type MessageConverterAlert = {
  severity: "error" | "warn" | "info";
  message: string;
  error?: Error;
  tip?: string;
};

export type MessageConverterEmitAlert = (alert: MessageConverterAlert, alertId?: string) => void;

export type MessageConverterContext = {
  emitAlert: MessageConverterEmitAlert;
};

export type RegisterMessageConverterArgs<Src> = {
  /** Stable name within this extension. Required to distinguish registrations of the same pair. */
  id?: string;
  /** Human-readable label for this converter's output settings. */
  displayName?: string;
  fromSchemaName: string;
  toSchemaName: string;
  /**
   * Indicates whether this converter is safe to run when messages are sampled to
   * only the latest-per-render-tick. If false or unset, the converter is treated
   * as needing all messages.
   */
  supportsLatestPerRenderTick?: boolean;
  converter: (
    msg: Src,
    event: Immutable<MessageEvent<Src>>,
    globalVariables?: Readonly<Record<string, VariableValue>>,
    context?: MessageConverterContext,
  ) => unknown;
  /**
   * Custom settings for the topics using the schema specified in the *toSchemaName* property
   */
  panelSettings?: Record<string, PanelSettings<unknown>>;
};

type BaseTopic = { name: string; schemaName?: string };
type TopicAlias = { name: string; sourceTopicName: string };

/**
 * An AliasFunction takes a list of data source topics and variables and outputs
 * a list of aliased topics.
 */
export type TopicAliasFunction = (
  args: Immutable<{
    topics: BaseTopic[];
    globalVariables: Readonly<Record<string, VariableValue>>;
  }>,
) => TopicAlias[];

export interface ExtensionContext {
  /** The current _mode_ of the application. */
  readonly mode: "production" | "development" | "test";

  registerPanel(params: ExtensionPanelRegistration): void;

  /**
   * Register a function to convert messages from one schema to another.
   *
   * A channel runtime invokes the converter and distributes its output to subscribers.
   * Panels can select the output by channel ID or through the `convertTo` option.
   * The return value of the converter function is the converted message and is provided to the
   * panel.
   *
   * If the converter function invocation returns _undefined_, the output of the converter for that
   * message is ignored and no message is provided to the panel. This is useful in instances where
   * you might want to selectively output a converted schema depending on the input message.
   */
  registerMessageConverter<Src>(args: RegisterMessageConverterArgs<Src>): void;

  /**
   * Registers a new alias function with the extension context. The function will be
   * called every time there is a new set of topics and variables and returns an array of
   * topic aliases.
   */
  registerTopicAliases(aliasFunction: TopicAliasFunction): void;

  registerCameraModel(args: RegisterCameraModelArgs): void;
}

export type ExtensionActivate = (extensionContext: ExtensionContext) => void;

// ExtensionModule describes the interface your extension entry level module must export
// as its default export
export interface ExtensionModule {
  activate: ExtensionActivate;
}

export const SETTINGS_ICONS = [
  "Add",
  "Addchart",
  "AutoAwesome",
  "Background",
  "Camera",
  "Cells",
  "Check",
  "Circle",
  "Clear",
  "Clock",
  "Collapse",
  "Cube",
  "Delete",
  "DragHandle",
  "Expand",
  "Flag",
  "Folder",
  "FolderOpen",
  "Grid",
  "Hive",
  "ImageProjection",
  "Map",
  "Move",
  "MoveDown",
  "MoveUp",
  "NorthWest",
  "Note",
  "NoteFilled",
  "Points",
  "PrecisionManufacturing",
  "Radar",
  "Settings",
  "Shapes",
  "Share",
  "Star",
  "SouthEast",
  "Timeline",
  "Topic",
  "Walk",
  "World",
] as const;

export type SettingsIcon = (typeof SETTINGS_ICONS)[number];

/**
 * A settings tree field specifies the input type and the value of a field
 * in the settings editor.
 */
export type SettingsTreeFieldAutocomplete = {
  input: "autocomplete";
  value?: string;
  items: string[];

  /**
   * Optional placeholder text displayed in the field input when value is undefined
   */
  placeholder?: string;
};

export type SettingsTreeFieldBoolean = {
  input: "boolean";
  value?: boolean;
};

export type SettingsTreeFieldRGB = {
  input: "rgb";
  value?: string;

  /**
   * Optional placeholder text displayed in the field input when value is undefined
   */
  placeholder?: string;

  /**
   * Optional field that's true if the clear button should be hidden.
   */
  hideClearButton?: boolean;
};

export type SettingsTreeFieldRGBA = {
  input: "rgba";
  value?: string;

  /**
   * Optional placeholder text displayed in the field input when value is undefined
   */
  placeholder?: string;

  /**
   * Optional field that's true if the clear button should be hidden.
   */
  hideClearButton?: boolean;
};

export type SettingsTreeFieldGradient = {
  input: "gradient";
  value?: [string, string];
};

export type SettingsTreeFieldMessagePath = {
  input: "messagepath";
  value?: string;
  validTypes?: string[];
  /** True if the input should allow math modifiers like @abs. */
  supportsMathModifiers?: boolean;
};

export type SettingsTreeFieldNumber = {
  input: "number";
  value?: number;
  step?: number;
  max?: number;
  min?: number;
  precision?: number;

  /**
   * Optional placeholder text displayed in the field input when value is undefined
   */
  placeholder?: string;
};

export type SettingsTreeFieldSelectNumber = {
  input: "select";
  value?: number | number[];
  options: Array<{ label: string; value: undefined | number; disabled?: boolean }>;
};

export type SettingsTreeFieldSelectString = {
  input: "select";
  value?: string | string[];
  options: Array<{ label: string; value: undefined | string; disabled?: boolean }>;
};

export type SettingsTreeFieldString = {
  input: "string";
  value?: string;

  /**
   * Optional placeholder text displayed in the field input when value is undefined
   */
  placeholder?: string;
};

export type SettingsTreeFieldToggleString = {
  input: "toggle";
  value?: string;
  options: string[] | Array<{ label: string; value: undefined | string }>;
};

export type SettingsTreeFieldToggleNumber = {
  input: "toggle";
  value?: number;
  options: number[] | Array<{ label: string; value: undefined | number }>;
};

export type SettingsTreeFieldSlider = {
  input: "slider";
  value?: number;
  min?: number;
  max?: number;
  step?: number;
};

export type SettingsTreeFieldVec3 = {
  input: "vec3";
  value?: [undefined | number, undefined | number, undefined | number];
  placeholder?: [undefined | string, undefined | string, undefined | string];
  step?: number;
  precision?: number;
  labels?: [string, string, string];
  max?: number;
  min?: number;
};

export type SettingsTreeFieldVec2 = {
  input: "vec2";
  value?: [undefined | number, undefined | number];
  placeholder?: [undefined | string, undefined | string];
  step?: number;
  precision?: number;
  labels?: [string, string];
  max?: number;
  min?: number;
};

export type SettingsTreeFieldLegendControl = {
  input: "legendcontrols";
  value?: undefined;
};

export type SettingsTreeFieldValue =
  | SettingsTreeFieldAutocomplete
  | SettingsTreeFieldBoolean
  | SettingsTreeFieldRGB
  | SettingsTreeFieldRGBA
  | SettingsTreeFieldGradient
  | SettingsTreeFieldMessagePath
  | SettingsTreeFieldNumber
  | SettingsTreeFieldSelectNumber
  | SettingsTreeFieldSelectString
  | SettingsTreeFieldString
  | SettingsTreeFieldToggleString
  | SettingsTreeFieldToggleNumber
  | SettingsTreeFieldSlider
  | SettingsTreeFieldVec3
  | SettingsTreeFieldVec2
  | SettingsTreeFieldLegendControl;

export type SettingsTreeField = SettingsTreeFieldValue & {
  /**
   * True if the field is disabled.
   */
  disabled?: boolean;

  /**
   * Optional help text to explain the purpose of the field.
   */
  help?: string;

  /**
   * The label displayed alongside the field.
   */
  label: string;

  /**
   * True if the field is readonly.
   */
  readonly?: boolean;

  /**
   * Optional message indicating any error state for the field.
   */
  error?: string;

  /**
   * Optional tooltip text displayed when hovering over the field.
   */
  tooltip?: string;
};

export type SettingsTreeFields = Record<string, undefined | SettingsTreeField>;

export type SettingsTreeChildren = Record<string, undefined | SettingsTreeNode>;

export type SettingsTreeNodeActionItem = {
  type: "action";

  /**
   * A unique idenfier for the action.
   */
  id: string;

  /**
   * A descriptive label for the action.
   */
  label: string;

  /**
   * Optional icon to display with the action.
   */
  icon?: SettingsIcon;

  /**
   * Specifies whether the item is rendered as an inline action or as an item in the
   * context menu. Defaults to "menu" if not specified. Inline items will be rendered
   * as an icon only if their icon is specified.
   */
  display?: "menu" | "inline";
};

export type SettingsTreeNodeActionDivider = { type: "divider" };

/**
 * An action included in the action menu for a settings node.
 */
export type SettingsTreeNodeAction = SettingsTreeNodeActionItem | SettingsTreeNodeActionDivider;

export type SettingsTreeNode = {
  /**
   * An array of actions that can be performed on this node.
   */
  actions?: SettingsTreeNodeAction[];

  /**
   * Other settings tree nodes nested under this node.
   */
  children?: SettingsTreeChildren;

  /**
   * Set to collapsed if the node should be initially collapsed.
   */
  defaultExpansionState?: "collapsed" | "expanded";

  /**
   * Optional message indicating any error state for the node.
   */
  error?: string;

  /**
   * Field inputs attached directly to this node.
   */
  fields?: SettingsTreeFields;

  /**
   * Optional icon to display next to the node label.
   */
  icon?: SettingsIcon;

  /**
   * An optional label shown at the top of this node.
   */
  label?: string;

  /** Optional annotation beside the node label, with additional detail on hover. */
  labelBadge?: { text: string; tooltip?: string };

  /**
   * True if the node label can be edited by the user.
   */
  renamable?: boolean;

  /**
   * Optional sort order to override natural object ordering. All nodes
   * with a sort order will be rendered before nodes all with no sort order.
   *
   * Nodes without an explicit order will be ordered according to ECMA
   * object ordering rules.
   *
   * https://262.ecma-international.org/6.0/#sec-ordinary-object-internal-methods-and-internal-slots-ownpropertykeys
   */
  order?: number | string;

  /**
   * An optional visibility status. If this is not undefined, the node
   * editor will display a visiblity toggle button and send update actions
   * to the action handler.
   **/
  visible?: boolean;

  /**
   * Filter Children by visibility status
   */
  enableVisibilityFilter?: boolean;

  /**
   * True if the node can be reordered via drag and drop.
   */
  reorderable?: boolean;
};

/**
 * Distributes Pick<T, K> across all members of a union, used for extracting structured
 * subtypes.
 */
type DistributivePick<T, K extends keyof T> = T extends unknown ? Pick<T, K> : never;

export type SettingsTreeActionUpdatePayload = { path: readonly string[] } & DistributivePick<
  SettingsTreeFieldValue,
  "input" | "value"
>;
export type SettingsTreeActionUpdate = {
  action: "update";
  payload: SettingsTreeActionUpdatePayload;
};

export type SettingsTreeActionPerformNode = {
  action: "perform-node-action";
  payload: { id: string; path: readonly string[] };
};

export type SettingsTreeActionReorder = {
  action: "reorder-node";
  payload: {
    path: readonly string[];
    targetPath: readonly string[];
  };
};

/**
 * Represents actions that can be dispatched to source of the SettingsTree to implement
 * edits and updates.
 */
export type SettingsTreeAction =
  | SettingsTreeActionUpdate
  | SettingsTreeActionPerformNode
  | SettingsTreeActionReorder;

export type SettingsTreeNodes = Record<string, undefined | SettingsTreeNode>;

/**
 * A settings tree is a tree of panel settings that can be displayed and edited in
 * the panel settings sidebar.
 *
 * Nodes and fields in the tree can be referred to by a string path, which collects
 * the keys of each node on the path from the root to the child node or field.
 *
 * For example, for the following tree:
 *
 *  root: {
 *    children: {
 *      a: {
 *        children: {
 *          b: {
 *            fields: {
 *              toggleMe: {
 *                label: "Toggle me",
 *                input: "boolean",
 *                value: false,
 *              },
 *            },
 *          },
 *        },
 *      },
 *    },
 *  },
 *
 * the path to the node at b would be ["a", "b"] and the path to the toggleMe
 * field would be ["a", "b", "toggleMe"]. These paths are used in the
 * actionHandler, which responds to updates to values in the tree, and also in
 * the focusedPath, which is used to focus the editor UI at a particular node
 * in the tree.
 */
export type SettingsTree = {
  /** Opt in to independent stream settings at ["topics", topic, channelId] when a channel ID is provided. */
  messageStreams?: readonly MessageStreamDescriptor[];
  /**
   * Handler to process all actions on the settings tree initiated by the UI.
   */
  actionHandler: (action: SettingsTreeAction) => void;

  /**
   * True if the settings editor should show the filter control.
   */
  enableFilter?: boolean;

  /**
   * Setting this will have a one-time effect of scrolling the editor to the
   * node at the path and highlighting it. This is a transient effect so it is
   * not necessary to subsequently unset this.
   */
  focusedPath?: readonly string[];

  /**
   * The settings tree root nodes. Updates to these will automatically be
   * reflected in the editor UI.
   */
  nodes: SettingsTreeNodes;
};
