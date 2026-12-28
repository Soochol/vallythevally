import { Fragment, type ReactNode, useState } from "react";
import { Skeleton } from "../overlay/State";
import { SlidingPlate } from "../overlay/PagePlate";
import { Segmented } from "../ui/Segmented";
import { SplitRow, SplitView } from "./SplitView";
import { attentionCount, orderTopics, type Topic, type TopicFilter } from "./topics";

interface Props<Id extends string> {
  readonly topics: readonly Topic<Id>[];
  readonly ready: boolean;
  readonly notice?: ReactNode;
  children(id: Id): ReactNode;
}

export function TopicSplit<Id extends string>({ topics, ready, notice, children }: Props<Id>) {
  const [filter, setFilter] = useState<TopicFilter>("all");
  const [selected, setSelected] = useState<Id | null | undefined>(undefined);
  const [opened, setOpened] = useState(false);
  const ordered = orderTopics(topics);
  const listedFor = (next: TopicFilter) => (next === "attention" ? ordered.filter((topic) => topic.attention !== null) : ordered);
  const listed = listedFor(filter);
  if (selected === undefined && ready) setSelected(listed[0]?.id ?? null);
  return (
    <>
      {notice}
      <SplitView
        opened={opened}
        onBack={() => setOpened(false)}
        list={
          <>
            <div className="ops-filter">
              <Segmented<TopicFilter>
                label="보기"
                variant="plain"
                size="sm"
                value={filter}
                options={[
                  { value: "attention", label: `확인할 것 ${attentionCount(topics)}` },
                  { value: "all", label: `전체 ${topics.length}` },
                ]}
                onChange={(next) => {
                  if (next === filter) return;
                  setFilter(next);
                  setSelected(listedFor(next)[0]?.id ?? null);
                }}
              />
            </div>
            {listed.length === 0 ? (
              <p className="ops-none">확인할 것이 없습니다</p>
            ) : (
              <ul className="ops-rows">
                <SlidingPlate as="li" soft />
                {listed.map((topic) => (
                  <SplitRow
                    key={topic.id}
                    title={topic.title}
                    state={topic.attention ?? topic.state}
                    tone={topic.attention === null ? undefined : "warn"}
                    detail={topic.detail}
                    aside={topic.aside}
                    current={topic.id === selected}
                    onSelect={() => {
                      setSelected(topic.id);
                      setOpened(true);
                    }}
                  />
                ))}
              </ul>
            )}
          </>
        }
        detail={
          selected === undefined ? (
            <Skeleton label="운영 상태를 불러오는 중" />
          ) : selected === null ? (
            <p className="ops-none">고른 항목이 없습니다</p>
          ) : (
            <Fragment key={selected}>{children(selected)}</Fragment>
          )
        }
      />
    </>
  );
}
