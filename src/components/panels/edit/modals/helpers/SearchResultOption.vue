<template>
    <div v-if="searchResults && searchResults[searchType].length > 0" class="subject-section"
        :class="{ 'scrollable-subjects': preferenceStore.returnValue('--b-edit-complex-scroll-independently'), 'small-container': this.numPopulatedResults() >= 3 && preferenceStore.returnValue('--b-edit-complex-scroll-independently'), 'medium-container': this.numPopulatedResults() == 2 && preferenceStore.returnValue('--b-edit-complex-scroll-independently'), 'large-container': this.numPopulatedResults() == 1 && preferenceStore.returnValue('--b-edit-complex-scroll-independently') }">
        <span class="subject-results-heading">{{ label }}</span>
        <span id="search-in-holder" v-if="label == 'LCNAF' && !['GEO', 'HUBS', 'ENTITIES'].includes(searchMode)">
            &nbsp;
            <button @click="setNafSearch('auth')" :class="[{ 'active': (nafSearch === 'auth' ) }]">auth</button>
            <button @click="setNafSearch('person')" :class="[{ 'active': (nafSearch === 'person') }]">person</button>
            <button @click="setNafSearch('corp')" :class="[{ 'active': (nafSearch === 'corp') }]">corp</button>
            <button @click="setNafSearch('conf')" :class="[{ 'active': (nafSearch === 'conf') }]">conf</button>
            <button @click="setNafSearch('geo')" :class="[{ 'active': (nafSearch === 'geo') }]">geo</button>
            <button @click="setNafSearch('all')" :class="[{ 'active': (nafSearch === 'all') }]">all</button>
            <button @click="setNafSearch('keyword')" :class="[{ 'active': (nafSearch === 'keyword') }]">keyword</button>
        </span>
        <span id="search-in-holder" v-if="['ENTITIES'].includes(searchMode)">
            &nbsp;
            <button @click="setNafSearch('subject')" :class="[{ 'active': (nafSearch === 'subject' ) }]">LCSH</button>
            <button @click="setNafSearch('cyac')" :class="[{ 'active': ( ['cyac', 'child'].includes(nafSearch) ) }]">CYAC</button>
        </span>
        <div v-for="(value, ix) in searchResults[searchType]" @click="$emit('selectContext', calculateIndex(ix))"
            @mouseover="setPickPosition(calculateIndex(ix))" :data-id="calculateIndex(ix)" :key="value.uri"
            :class="['fake-option', {'not-usable': !checkIsUsable(value), 'unselected': (currSel != calculateIndex(ix)), 'selected': (currSel == calculateIndex(ix)), 'picked': (pickLookup[calculateIndex(ix)] && pickLookup[calculateIndex(ix)].picked) }]">
            <span class='label' v-if="value.suggestLabel && value.suggestLabel.length > 100">{{ value.suggestLabel.substring(0, 100)
            }}...</span>
            <span class='label' v-else-if="value.literal">
                {{ value.label }} [Literal]
            </span>
            <span v-else class="label">{{ value.suggestLabel }}</span>
            <span v-if="searchType == 'names'"> [LCNAF]</span>
            <span v-if="value.collections">
                {{ buildAddtionalInfo(value.collections) }}
                <!-- :style="{'background-color': setBackgroundColor(name.count, searchResults.names)}" -->
                <span class="from-auth" v-if="checkFromAuth(value)"> (Auth)</span>
                <span class="from-rda" v-if="checkFromRda(value)"> [RDA]</span>
                <span v-if="value.count && value.count > 0" class="usage-count">
                    {{ buildCount(value) }}
                </span>
                <span v-if="value.entity" class="usage-count">
                    {{ buildCount(value) }}
                </span>
            </span>
            <div class="may-sub-container" style="display: inline;">
                <AuthTypeIcon
                    v-if="value.collections && value.collections.includes('http://id.loc.gov/authorities/subjects/collection_SubdivideGeographically')"
                    :type="'may subd geog'"></AuthTypeIcon>
            </div>
        </div>
    </div>
</template>

<script>

import { usePreferenceStore } from '@/stores/preference'
import { useProfileStore } from '@/stores/profile'
import { useConfigStore } from '@/stores/config'
import { mapStores, mapState, mapWritableState } from 'pinia'
import short from 'short-uuid'

import AuthTypeIcon from "@/components/panels/edit/fields/helpers/AuthTypeIcon.vue";
import utilsNetwork from '@/lib/utils_network';


export default {
    name: "SubjectEditor2",
    components: {
        AuthTypeIcon,
    },
    props: {
        searchType: String,
        label: String,
        index: String,
        searchResults: Object,
        pickLookup: Object,
        searchMode: String,
        currSel: Number,
        nafSearchType: String,
    },

    watch: {},

    data: function () {
        return {
            pickPostion: 0,
            nafSearch: 'auth',
            searchMap: {
                'auth': 'NAF Auth Names',
                'person': 'NAF Personal Names',
                'corp': 'NAF Corporate Name',
                'conf': 'NAF Conference Name',
                'geo': 'NAF Geographic',
                'all': 'NAF All',
                'keyword': 'keyword',
                'subject': 'subject',
                'cyac': 'cyac'
            }
        }
    },

    computed: {
        ...mapStores(usePreferenceStore),
        ...mapState(usePreferenceStore, ['diacriticUseValues', 'diacriticUse', 'diacriticPacks']),
        ...mapState(useProfileStore, ['returnComponentByPropertyLabel']),
        ...mapWritableState(useProfileStore, ['activeProfile', 'setValueLiteral', 'subjectEditor2']),
    },

    methods: {
        setNafSearch: function(searchType){
            this.nafSearch = searchType

            this.$emit('nafSearch', this.searchMap[searchType])
        },

        checkFromRda: function (data) {
            let notes = data.extra.notes || []
            let isRda = false

            for (let note of notes) {
                if (note.includes("$erda")) {
                    isRda = true
                }
            }

            return isRda && this.checkIsUsable(data)
        },
        checkFromAuth: function (data) {
            let identifiers = data.extra.identifiers || []
            let looksLikeLccn = identifiers.filter((i) => i.startsWith("n")).length > 0 ? true : false
            return looksLikeLccn && this.checkIsUsable(data)
        },
        checkIsUsable: function(data) {
            let notes = data.extra.notes || []
            let sources = data.extra.sources || []
            let needsUpdate = notes.filter((i) => i.includes("CANNOT BE USED") ? true : false).length > 0
            if (!needsUpdate){
                needsUpdate = notes.filter((i) => i.includes("not valid for use as a subject") ? true : false).length > 0
            }
            if (!needsUpdate){
                needsUpdate = sources.filter((i) => i.includes("not valid for use as a subject") ? true : false).length > 0
            }

            if (data.extra.lcusages){
                needsUpdate = true
            }

            return !needsUpdate
        },
        calculateIndex: function (i) {
            const searchResults = this.searchResults
            try {
                if (this.searchMode == 'CHILD' && this.searchType == 'names'){
                    let simpleResults = this.searchResults.subjectsChildren.length
                    return simpleResults + i
                } else {
                    let f = new Function('searchResults', "return " + this.index.replace('ix', i))
                    return f(searchResults)
                }
            } catch (err) {
                return i
            }
        },
        numPopulatedResults: function () {
            let count = 0
            for (let key of Object.keys(this.searchResults)) {
                if (this.searchResults[key].length >= 1) {
                    count++
                }
            }
            return count
        },
        setPickPosition: function (pickPosition) {
            this.pickPostion = pickPosition
            this.$emit('emitLoadContext', pickPosition)
        },
        buildCount: function (subject) {
            if (subject.count) {
                return "[" + subject.count + "]"
            }

            if (subject.entity && subject.extra.sources){
                let sources = subject.extra.sources
                for (let source of sources){
                    if (source.includes('Approximate usage')){
                        return "[" + source.replace("found : Approximate usage: ", "") + "]"
                    }
                }
            }

            return ""

        },
        buildAddtionalInfo: function (collections) {
            if (collections) {
                let out = []
                if (collections.includes("http://id.loc.gov/authorities/subjects/collection_LCSHAuthorizedHeadings") || collections.includes("http://id.loc.gov/authorities/subjects/collection_NamesAuthorizedHeadings")) {
                    out.push(" (Auth Hd)")
                } else if (collections.includes("http://id.loc.gov/authorities/subjects/collection_GenreFormSubdivisions")) {
                    out.push(" (GnFrm)")
                } else if (collections.includes("http://id.loc.gov/authorities/subjects/collection_GeographicSubdivisions")) {
                    out.push(" (GeoSubDiv)")
                } else if (collections.includes("http://id.loc.gov/authorities/subjects/collection_LCSH_Childrens")) {
                    out.push(" (ChldSubj)")
                } else if (collections.includes("http://id.loc.gov/authorities/subjects/collection_Subdivisions")) {
                    out.push(" (SubDiv)")
                }

                // favor SubDiv over GnFrm
                if (out.includes("(GnFrm)") && collections.includes("http://id.loc.gov/authorities/subjects/collection_Subdivisions")) {
                    out = [" (SubDiv)"]
                }

                // if (collections.includes("LCNAF")){
                //     out.push("[LCNAF]")
                // }

                return out.join(" ")
            } else {
                return " "
            }
        },
    },

    created: function () { },
    before: function () { },
    mounted: function () {
        let map = {
                'NAF Auth Names': 'auth',
                'NAF Personal Names': 'person',
                'NAF Corporate Name': 'corp',
                'NAF Conference Name': 'conf',
                'NAF Geographic': 'geo',
                'NAF All': 'all',
                'keyword': 'keyword',
                'subject': 'subject',
                'child': 'cyac',
            }

        this.nafSearch = map[this.nafSearchType]
    },
    updated: function () { }
}
</script>


<style>
.picked .label{
    font-weight: bold;
}

.not-usable{
    color: red;
}

.small-container {
  height: 33%;
}

.medium-container {
  height: 50%;
}

.large-container {
  height: 90%;
}

#search-in-holder button {
  font-size: 0.85em;
  background-color: white;
  color: black;
  border: solid 1px #c1c1c1;
}

#search-in-holder .active {
  background-color: whitesmoke;
  -webkit-box-shadow: inset 0px 0px 5px #c1c1c1;
  -moz-box-shadow: inset 0px 0px 5px #c1c1c1;
  box-shadow: inset 0px 0px 5px #c1c1c1;
}


@media (height < 600px){
  div:has(.subject-section){
    overflow: scroll !important;
  }
}

</style>