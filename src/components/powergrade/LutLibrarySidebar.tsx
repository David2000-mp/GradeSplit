import React from 'react';
import { Check, FolderPlus, Search, Star, X } from 'lucide-react';
import type { LocalLutItem, LocalLutLibrary } from '../../types';

export type LutCategoryFilter = 'favs' | 'film' | 'creative' | 'igualar' | 'conversion' | 'all';

interface LutLibrarySidebarProps {
  library: LocalLutLibrary | null;
  compatibleLookCount?: number;
  isScanningLuts: boolean;
  catFilter: LutCategoryFilter;
  selectedPack: string;
  searchQuery: string;
  favLutIds: string[];
  availablePacks: Array<{ name: string; count: number }>;
  filteredLuts: LocalLutItem[];
  visibleLuts: LocalLutItem[];
  visibleCount: number;
  activeLutId: string | null;
  thumbUrls: Record<string, string>;
  fallbackThumbUrl: string;
  onChangeCategory: (cat: LutCategoryFilter) => void;
  onChangePack: (pack: string) => void;
  onChangeSearch: (query: string) => void;
  onBrowseExternalCube: () => void;
  onAddExtraLutFolder: () => void;
  onSelectLookLut: (item: LocalLutItem) => void;
  onToggleFavoriteLut: (id: string) => void;
  onLoadMore: () => void;
  auditProgress?: { done: number; total: number; blocked: number } | null;
  onStartLibraryAudit?: () => void;
  onCancelLibraryAudit?: () => void;
}

export const LutLibrarySidebar: React.FC<LutLibrarySidebarProps> = React.memo(
  ({
    library,
    compatibleLookCount,
    isScanningLuts,
    catFilter,
    selectedPack,
    searchQuery,
    favLutIds,
    availablePacks,
    filteredLuts,
    visibleLuts,
    visibleCount,
    activeLutId,
    thumbUrls,
    fallbackThumbUrl,
    onChangeCategory,
    onChangePack,
    onChangeSearch,
    onBrowseExternalCube,
    onAddExtraLutFolder,
    onSelectLookLut,
    onToggleFavoriteLut,
    onLoadMore,
    auditProgress = null,
    onStartLibraryAudit,
    onCancelLibraryAudit,
  }) => {
    const categories: ReadonlyArray<readonly [LutCategoryFilter, string]> = [
      ['favs', `★ ${favLutIds.length}`],
      ['film', 'Film'],
      ['creative', 'Creativos'],
      ['igualar', 'IGUALAR'],
      ['conversion', 'CST Log→709'],
      ['all', 'Todos'],
    ];

    return (
      <div className="pg-section" style={{ flex: 1 }}>
        <div className="pg-sec-head">
          <span
            title={
              catFilter === 'conversion'
                ? 'LUTs técnicas de entrada Log/Cámara: al hacer clic se asignan al nodo 01_INPUT_CST.'
                : 'Se muestran únicamente LUTs compatibles con la ranura Display Rec.709 (las conversiones Log/HDR se gestionan en CST Log→709).'
            }
          >
            {catFilter === 'conversion'
              ? `CST Log→709 (${filteredLuts.length})`
              : `LUTs compatibles ${library ? `(${compatibleLookCount ?? filteredLuts.length})` : isScanningLuts ? '…' : ''}`}
          </span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {onStartLibraryAudit && library && library.items.length > 0 && !auditProgress && (
              <button
                type="button"
                className="text-link"
                onClick={onStartLibraryAudit}
                title="Audita en segundo plano las LUTs .cube no verificadas y filtra automáticamente las incompatibles"
              >
                Auditar
              </button>
            )}
            <button type="button" className="text-link" onClick={onBrowseExternalCube}>
              .cube
            </button>
            <button type="button" className="text-link" onClick={onAddExtraLutFolder}>
              <FolderPlus size={11} style={{ verticalAlign: -1 }} /> Carpeta
            </button>
          </div>
        </div>

        {auditProgress && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '5px 8px',
              marginBottom: 6,
              borderRadius: 6,
              background: 'rgba(255, 196, 0, 0.08)',
              border: '1px solid rgba(255, 196, 0, 0.3)',
              fontSize: 10.5,
              color: '#f0eee8',
            }}
          >
            <span>
              Auditando .cube ({auditProgress.done}/{auditProgress.total}) · {auditProgress.blocked} incompatibles
            </span>
            {onCancelLibraryAudit && (
              <button type="button" className="text-link" onClick={onCancelLibraryAudit}>
                Cancelar
              </button>
            )}
          </div>
        )}

        <div className="pg-cat-pills">
          {categories.map(([cat, lbl]) => (
            <button
              key={cat}
              type="button"
              className={`pg-cat-pill ${catFilter === cat ? 'active' : ''}`}
              onClick={() => onChangeCategory(cat)}
            >
              {lbl}
            </button>
          ))}
        </div>

        {catFilter !== 'favs' && (
          <select
            className="select-input"
            value={selectedPack}
            onChange={(e) => onChangePack(e.target.value)}
          >
            <option value="ALL">Todos los paquetes ({filteredLuts.length} LUTs)</option>
            {availablePacks.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} ({p.count})
              </option>
            ))}
          </select>
        )}

        <div className="pg-search-wrap">
          <Search size={12} className="pg-search-icon" />
          <input
            type="text"
            className="text-input pg-search-input"
            placeholder="Buscar Kodak, Fuji, 2383, DJI…"
            value={searchQuery}
            onChange={(e) => onChangeSearch(e.target.value)}
          />
          {searchQuery && (
            <button type="button" className="pg-search-clear" onClick={() => onChangeSearch('')}>
              <X size={11} />
            </button>
          )}
        </div>

        {isScanningLuts ? (
          <div className="pg-lut-empty">Buscando LUTs instalados…</div>
        ) : visibleLuts.length === 0 ? (
          <div className="pg-lut-empty">
            {catFilter === 'favs'
              ? 'Aún no marcas LUTs con ★.'
              : 'No se encontraron LUTs con ese filtro.'}
          </div>
        ) : (
          <>
            <div className="pg-lut-grid">
              {visibleLuts.map((item) => {
                const isActive = activeLutId === item.id;
                const isFav = favLutIds.includes(item.id);
                const thumb = thumbUrls[item.id];
                return (
                  <div
                    key={item.id}
                    className={`pg-lut-card ${isActive ? 'active' : ''}`}
                    onClick={() => onSelectLookLut(item)}
                    title={`${item.name}\nPaquete: ${item.pack}`}
                  >
                    <div className="pg-lut-thumb">
                      {thumb ? (
                        <img src={thumb} alt={item.name} />
                      ) : (
                        <img src={fallbackThumbUrl} alt={item.name} style={{ opacity: 0.45 }} />
                      )}
                      <span className="pg-lut-space-tag">{item.spaceTag}</span>
                      <button
                        type="button"
                        className={`pg-lut-star ${isFav ? 'on' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavoriteLut(item.id);
                        }}
                      >
                        <Star size={10} fill={isFav ? 'currentColor' : 'none'} />
                      </button>
                      {isActive && (
                        <span className="pg-lut-active-badge">
                          <Check size={10} />
                        </span>
                      )}
                    </div>
                    <span className="pg-lut-name">{item.name}</span>
                  </div>
                );
              })}
            </div>

            {filteredLuts.length > visibleCount && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: '100%', marginTop: 8 }}
                onClick={onLoadMore}
              >
                Ver más LUTs ({filteredLuts.length - visibleCount} restantes)
              </button>
            )}
          </>
        )}
      </div>
    );
  }
);

LutLibrarySidebar.displayName = 'LutLibrarySidebar';
