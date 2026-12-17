import { PROFILE_NAV_GROUPS } from './useSectionScrollSpy';
import type { ProfileNavItem, ProfileSectionKey } from './useSectionScrollSpy';

export interface ProfileSectionNavProps {
  items: ReadonlyArray<ProfileNavItem>;
  activeKey: ProfileSectionKey;
  variant: 'rail' | 'chips';
  onSelect: (key: ProfileSectionKey) => void;
}

export function ProfileSectionNav({
  items,
  activeKey,
  variant,
  onSelect,
}: ProfileSectionNavProps) {
  if (items.length === 0) return null;

  if (variant === 'chips') {
    return (
      <nav className="profile-chips" aria-label="Разделы настроек">
        {items.map((item) => {
          const Icon = item.icon;
          const active = item.key === activeKey;
          return (
            <button
              key={item.key}
              type="button"
              className={`profile-chip${active ? ' profile-chip--active' : ''}`}
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelect(item.key)}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    );
  }

  return (
    <nav className="profile-rail" aria-label="Разделы настроек">
      <p className="profile-rail__title">Настройки</p>
      {PROFILE_NAV_GROUPS.map((group) => {
        const groupItems = items.filter((item) => item.group === group.id);
        if (groupItems.length === 0) return null;
        return (
          <div key={group.id} className="profile-rail__group">
            <p className="profile-rail__group-label">{group.label}</p>
            <ul className="profile-rail__list">
              {groupItems.map((item) => {
                const Icon = item.icon;
                const active = item.key === activeKey;
                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      className={`profile-rail__item${active ? ' profile-rail__item--active' : ''}`}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => onSelect(item.key)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
