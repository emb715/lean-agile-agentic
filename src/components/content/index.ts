import Box from './Box.astro';
import Columns from './Columns.astro';
import Note from './Note.astro';
import Small from './Small.astro';
import Caption from './Caption.astro';
import Pill from './Pill.astro';
import Flow from './Flow.astro';
import Layers from './Layers.astro';
import Layer from './Layer.astro';
import Orchestrator from './Orchestrator.astro';
import Tree from './Tree.astro';
import Level from './Level.astro';
import Antipatterns from './Antipatterns.astro';
import Anti from './Anti.astro';
import Example from './Example.astro';
import Eg from './Eg.astro';
import Table from './Table.astro';
import HookWalkthrough from './HookWalkthrough.astro';
import DriftTimeline from './DriftTimeline.astro';
import FlagClock from './FlagClock.astro';

/** Everything an MDX file may use without importing. `table` maps the native element. */
export const mdxComponents = {
  Box, Columns, Note, Small, Caption, Pill, Flow, Layers, Layer, Orchestrator,
  Tree, Level, Antipatterns, Anti, Example, Eg, HookWalkthrough, DriftTimeline, FlagClock, table: Table,
};
